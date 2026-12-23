/**
 * The scenes the interface is built and tested against: the prototype's 10, and the states
 * the prototype did not show (ui-design section 8), and M6's Git states. Each is reached by
 * playing commands through the server's own rules (world.ts), so no scene is a state the
 * server could not be in.
 */
import type { ApprovalRequest, HookFact, HookSetup, Provider, TerminalAsk } from "@c3code/contracts"
import { MAX_WORK_MS } from "@c3code/core"
import { MockTerminal } from "./terminal.ts"
import { DEFAULT_SCRIPT, type FileChange, GOAL, MockWorld, NO_PROCESSES, type Script } from "./world.ts"

export const TEAM = "login-limit"
/** Two older teams, so the task list has something in each group. */
const OTHERS = { done: "docs-typos", active: "cache-headers" }

export interface Scene {
  readonly label: string
  /** True for the Git layer's states (M6): the checks of plan step 10 run on these again. */
  readonly git?: boolean
  readonly build: (world: MockWorld) => void
}

const GOALS: Readonly<Record<string, string>> = {
  [OTHERS.done]: "修正文档里的错别字。",
  [OTHERS.active]: "给静态文件加上缓存头。",
}

const create = (world: MockWorld, script: Script = DEFAULT_SCRIPT, team = TEAM) => {
  world.create(team, script)
  const goal = GOALS[team] ?? GOAL
  world.user({ teamId: team, requestId: `${team}-create`, command: { _tag: "CreateTeam", goal, lead: "claude" } })
  world.runUntilIdle()
}

const approve = (world: MockWorld, team = TEAM) => {
  const { pending, git } = world.snapshot(team).team
  if (pending === null) throw new Error("no plan to approve")
  const acknowledged = [...new Set((git?.inspection?.warnings ?? []).map((w) => w.kind))]
  const outcome = world.user({
    teamId: team,
    requestId: `${team}-approve-${pending.version}`,
    command: { _tag: "DecidePlan", version: pending.version, approve: true, note: null, acknowledged },
  })
  if (!outcome.ok) throw new Error(outcome.reason)
}

const user = (world: MockWorld, command: Parameters<MockWorld["user"]>[0]["command"]) => {
  const outcome = world.user({ teamId: TEAM, requestId: `u-${command._tag}-${Math.random()}`, command })
  if (!outcome.ok) throw new Error(`${command._tag}: ${outcome.reason}`)
  world.runUntilIdle()
}

/** Every task delivered, merged and reviewed: ready to save. */
const ready = (world: MockWorld, script: Script = DEFAULT_SCRIPT) => {
  needs(world, script)
  decideAll(world)
}

const holdWorkers = (world: MockWorld) => {
  world.hold(TEAM, "w-backend")
  world.hold(TEAM, "w-tests")
}

/** The server's timer found that this agent had worked for 30 minutes without a break. */
const workLimit = (world: MockWorld, agentId: "lead" | "w-backend") => {
  create(world)
  holdWorkers(world)
  approve(world)
  world.runUntilIdle()
  if (agentId === "lead") {
    world.hold(TEAM, "lead")
    user(world, { _tag: "SendToLead", text: "先整理一下现有的限流代码。" })
  }
  const agent = world.snapshot(TEAM).team.agents[agentId]
  if (agent?.launchId == null || agent.turn === null) throw new Error(`${agentId} is not in a turn`)
  world.system(TEAM, {
    _tag: "StopAtWorkLimit",
    agentId,
    launchId: agent.launchId,
    turnId: agent.turn.id,
    limitMs: MAX_WORK_MS,
  })
  world.runUntilIdle()
}

/** The point where one approval and one question wait for the user. */
const needs = (world: MockWorld, script: Script = DEFAULT_SCRIPT) => {
  create(world, script)
  approve(world)
  world.runUntilIdle()
}

const decideAll = (world: MockWorld) => {
  const { team } = world.snapshot(TEAM)
  for (const a of team.approvals.filter((x) => x.state === "pending")) {
    world.user({
      teamId: TEAM,
      requestId: `ok-${a.id}`,
      command: { _tag: "DecideApproval", approvalId: a.id, approve: true, note: null },
    })
  }
  for (const q of team.questions.filter((x) => x.status === "user")) {
    world.user({
      teamId: TEAM,
      requestId: `ans-${q.id}`,
      command: { _tag: "AnswerUserQuestion", questionId: q.id, text: "账号和 IP 都计算，任一个超过就限制。" },
    })
  }
  world.runUntilIdle()
}

/** O4: w-backend runs in a terminal, in the middle of its first turn. Returns its launch. */
const inTerminal = (w: MockWorld, hooks: HookSetup): string => {
  create(w)
  w.terminalAgents.set(`${TEAM}/w-backend`, hooks)
  holdWorkers(w)
  approve(w)
  w.runUntilIdle()
  const launchId = w.snapshot(TEAM).team.agents["w-backend"]?.launchId
  if (launchId == null) throw new Error("w-backend has no launch")
  const terminal = new MockTerminal(launchId)
  terminal.print("\u001b[1mreading\u001b[0m src/auth/login.ts\r\n\u001b[32mok\u001b[0m 3 files\r\n$ ")
  w.terminals.set(`${TEAM}/w-backend`, terminal)
  return launchId
}

/** O6: w-backend, in a terminal, asks for an approval through its CLI's hook. */
const asksInTerminal = (w: MockWorld, ask: TerminalAsk, request: Partial<ApprovalRequest>) => {
  const launch = { agentId: "w-backend", launchId: inTerminal(w, "installed") }
  const hook = (fact: HookFact) => w.system(TEAM, { _tag: "RecordHook", ...launch, at: w.clock(), fact })
  hook({ _tag: "Prompt", session: "s1", prompt: "p1" })
  if (ask._tag === "Question")
    hook({ _tag: "Ask", session: "s1", waitingFor: "permission", tool: request.tool ?? "Bash" })
  w.system(TEAM, {
    _tag: "RequestApproval",
    ...launch,
    key: "1-1",
    ask,
    request: {
      kind: "command",
      tool: "Bash",
      command: null,
      cwd: "/tmp/c3code/worktrees/w-backend",
      reason: null,
      files: null,
      ...request,
    },
  })
}

/** The stop of each agent waits, so the team stays "stopping". */
const holdStops = (world: MockWorld, ids: ReadonlyArray<string>) => {
  for (const id of ids) world.hold(TEAM, `stop:${id}`)
}

const stop = (world: MockWorld) => {
  world.user({ teamId: TEAM, requestId: "stop", command: { _tag: "StopTeam" } })
  world.runUntilIdle()
}

const background = (world: MockWorld) => {
  create(world, DEFAULT_SCRIPT, OTHERS.done)
  approve(world, OTHERS.done)
  world.runUntilIdle()
  const done = world.snapshot(OTHERS.done).team
  for (const a of done.approvals) {
    world.user({
      teamId: OTHERS.done,
      requestId: `bg-${a.id}`,
      command: { _tag: "DecideApproval", approvalId: a.id, approve: true, note: null },
    })
  }
  for (const q of done.questions.filter((x) => x.status === "user")) {
    world.user({
      teamId: OTHERS.done,
      requestId: `bg-${q.id}`,
      command: { _tag: "AnswerUserQuestion", questionId: q.id, text: "都算。" },
    })
  }
  world.runUntilIdle()
  const merged = world.snapshot(OTHERS.done).team.git?.merge.newFiles ?? []
  world.user({
    teamId: OTHERS.done,
    requestId: "bg-save",
    command: { _tag: "SaveResult", branch: "c3code/docs-typos", newFiles: merged },
  })
  world.runUntilIdle()
  create(world, DEFAULT_SCRIPT, OTHERS.active)
}

const dshScript: Script = {
  ...DEFAULT_SCRIPT,
  plan: {
    ...DEFAULT_SCRIPT.plan,
    tasks: DEFAULT_SCRIPT.plan.tasks.map((t) => (t.taskId === "backend" ? { ...t, provider: "dsh" } : t)),
  },
}

const conflictScript: Script = { ...DEFAULT_SCRIPT, git: { ...DEFAULT_SCRIPT.git, conflictTask: "tests" } }

/** Long enough to measure (M7 plan criterion 12): 5,000 changed lines. */
const longChanges: ReadonlyArray<FileChange> = Array.from({ length: 50 }, (_, f) => ({
  path: `src/auth/generated-${String(f).padStart(2, "0")}.ts`,
  lines: Array.from({ length: 100 }, (_line, i) => ({
    kind: i % 3 === 0 ? ("ctx" as const) : ("add" as const),
    text: `export const limit${f}_${i} = { account: ${i}, ip: ${f}, window: 60 } // ${"x".repeat(i % 40)}`,
  })),
}))

export const DIRECT_TASK = "登录失败时写一行日志。"

/** v0.1.2: a direct task whose agent was asked to do this, as far as it gets without the user. */
const startDirect = (world: MockWorld, script: Script = DEFAULT_SCRIPT, provider: Provider = "claude") => {
  world.create(TEAM, script)
  user(world, { _tag: "StartDirect", task: DIRECT_TASK, provider })
}

const saveDirect = (world: MockWorld, branch: string) => {
  const newFiles = world.snapshot(TEAM).team.git?.merge.newFiles ?? []
  user(world, { _tag: "SaveResult", branch, newFiles })
}

const DIRTY = {
  kind: "uncommitted-changes" as const,
  detail: "3 files have changes that are not committed; the agents start from the last commit and do not see them",
}

export const SCENES = {
  empty: { label: "新任务", build: () => {} },
  plan: { label: "确认计划", build: (w) => create(w) },
  "plan-dsh": { label: "确认计划（有 dsh）", build: (w) => create(w, dshScript) },
  "plan-dirty": {
    label: "确认计划（仓库有提醒）",
    git: true,
    build: (w) =>
      create(w, {
        ...DEFAULT_SCRIPT,
        git: {
          ...DEFAULT_SCRIPT.git,
          warnings: [
            {
              kind: "uncommitted-changes",
              detail:
                "3 files have changes that are not committed; the agents start from the last commit and do not see them",
            },
            { kind: "shallow-clone", detail: "this is a shallow clone: history before it is missing" },
          ],
        },
      }),
  },
  "plan-refused": {
    label: "仓库不能用",
    git: true,
    build: (w) =>
      create(w, {
        ...DEFAULT_SCRIPT,
        git: { ...DEFAULT_SCRIPT.git, refused: "this repository has no commit to start from" },
      }),
  },
  working: {
    label: "工作中",
    build: (w) => {
      create(w)
      holdWorkers(w)
      approve(w)
      w.runUntilIdle()
    },
  },
  said: {
    label: "agent 说的话",
    build: (w) => {
      create(w)
      holdWorkers(w)
      approve(w)
      w.runUntilIdle()
      const say = (agentId: string, text: string) => {
        const { launchId } = w.snapshot(TEAM).team.agents[agentId]!
        if (launchId === null) throw new Error(`${agentId} is not running`)
        w.system(TEAM, { _tag: "RecordSaid", agentId, launchId, text })
      }
      say("w-backend", "我先看一下登录接口现在怎么限流。")
      say(
        "w-backend",
        "找到了：限流在 src/auth/login.ts。\n\n我会这样改：\n1. 每个 IP 每分钟最多 5 次\n2. 超过时返回 429",
      )
    },
  },
  needs: { label: "等你处理（2 项）", build: (w) => needs(w) },
  "waiting-lead": {
    label: "等主 agent",
    build: (w) => {
      create(w)
      w.hold(TEAM, "w-tests")
      approve(w)
      w.runUntilIdle()
      w.hold(TEAM, "lead")
      w.release(TEAM, "w-tests")
      w.runUntilIdle()
    },
  },
  review: {
    label: "审阅中",
    build: (w) => {
      needs(w)
      w.hold(TEAM, "reviewer")
      decideAll(w)
    },
  },
  ready: { label: "等你确认", git: true, build: (w) => ready(w) },
  conflict: { label: "有冲突", git: true, build: (w) => ready(w, conflictScript) },
  "conflict-user": {
    label: "自己解决冲突",
    git: true,
    build: (w) => {
      ready(w, conflictScript)
      user(w, { _tag: "ResolveConflict", by: "user" })
    },
  },
  "conflict-waiting": {
    label: "有冲突，主 agent 还没提方案",
    git: true,
    build: (w) => {
      create(w, { ...conflictScript, approvalTask: null, questionTask: null })
      holdWorkers(w)
      approve(w)
      w.runUntilIdle()
      w.hold(TEAM, "lead")
      w.release(TEAM, "w-backend")
      w.release(TEAM, "w-tests")
      w.runUntilIdle()
    },
  },
  "conflict-left": {
    label: "执行 agent 交回时冲突还没解决",
    git: true,
    build: (w) => {
      ready(w, { ...conflictScript, git: { ...conflictScript.git, reworkLeavesMarkers: true } })
      user(w, { _tag: "ResolveConflict", by: "agent" })
    },
  },
  "conflict-left-twice": {
    label: "冲突返工两次都没解决",
    git: true,
    build: (w) => {
      ready(w, { ...conflictScript, git: { ...conflictScript.git, reworkLeavesMarkers: true } })
      user(w, { _tag: "ResolveConflict", by: "agent" })
      user(w, { _tag: "ResolveConflict", by: "agent" })
    },
  },
  "conflict-markers": {
    label: "自己解决冲突，文件还没改好",
    git: true,
    build: (w) => {
      ready(w, { ...conflictScript, git: { ...conflictScript.git, markersLeft: 2 } })
      user(w, { _tag: "ResolveConflict", by: "user" })
      w.runUntilIdle()
      user(w, { _tag: "MarkResolved" })
      w.runUntilIdle()
    },
  },
  "review-stale": {
    label: "审阅已过期",
    git: true,
    build: (w) => {
      ready(w)
      w.hold(TEAM, "git:review")
      user(w, { _tag: "ReworkTask", taskId: "tests", note: "把 Retry-After 的测试也加上。" })
    },
  },
  outside: {
    label: "超出范围",
    git: true,
    build: (w) => ready(w, { ...DEFAULT_SCRIPT, outside: { tests: ["package.json"] } }),
  },
  unconfirmed: {
    label: "没有审批的改动（dsh）",
    git: true,
    build: (w) =>
      ready(w, {
        ...dshScript,
        unapproved: {
          backend: {
            files: ["src/auth/session.ts"],
            tools: [{ tool: "write_file", detail: "src/auth/session.ts" }],
            commands: ["pnpm test -- test/auth/login.test.ts"],
          },
        },
      }),
  },
  blocked: {
    label: "保存前的检查没有通过",
    git: true,
    build: (w) => {
      ready(w)
      w.system(TEAM, {
        _tag: "RecordGitBlocked",
        operation: "save",
        reason: "w-backend's worktree changed after it was recorded: src/auth/login.ts",
        tasks: ["backend"],
      })
    },
  },
  /** R2, R3: a step that failed every time waits for the user; the result cannot be saved meanwhile. */
  effect: {
    label: "一步失败了，等你决定",
    git: true,
    build: (w) => {
      ready(w)
      w.system(TEAM, {
        _tag: "RecordEffect",
        effectId: 41,
        intent: { _tag: "MergeTasks" },
        state: "failed",
        detail: "Error: git merge-tree exited with 128",
        attempts: 3,
      })
    },
  },
  saved: {
    label: "已保存",
    git: true,
    build: (w) => {
      ready(w)
      const { git } = w.snapshot(TEAM).team
      user(w, { _tag: "SaveResult", branch: "c3code/login-limit", newFiles: git?.merge.newFiles ?? [] })
    },
  },
  "save-failed": {
    label: "没有保存成功",
    git: true,
    build: (w) => {
      ready(w)
      const { git } = w.snapshot(TEAM).team
      user(w, { _tag: "SaveResult", branch: "main", newFiles: git?.merge.newFiles ?? [] })
    },
  },
  "conflict-arrives": {
    label: "冲突快要出现",
    git: true,
    build: (w) => {
      create(w, { ...conflictScript, approvalTask: null, questionTask: null })
      holdWorkers(w)
      approve(w)
      w.runUntilIdle()
    },
  },
  "agent-stopped": {
    label: "单独停止了一个 agent",
    build: (w) => {
      create(w)
      holdWorkers(w)
      approve(w)
      w.runUntilIdle()
      user(w, { _tag: "StopAgent", agentId: "w-backend" })
    },
  },
  "agent-limit": {
    label: "一个 agent 连续工作满 30 分钟",
    build: (w) => workLimit(w, "w-backend"),
  },
  "lead-limit": {
    label: "主 agent 连续工作满 30 分钟",
    build: (w) => workLimit(w, "lead"),
  },
  "agent-exited": {
    label: "一个 agent 自己退出了",
    build: (w) => {
      create(w)
      holdWorkers(w)
      approve(w)
      w.runUntilIdle()
      // M8: its process ended without the user stopping it, while the team goes on.
      const launchId = w.snapshot(TEAM).team.agents["w-backend"]?.launchId
      if (launchId != null)
        w.system(TEAM, { _tag: "RecordEnd", agentId: "w-backend", launchId, confirmed: true, detail: NO_PROCESSES })
    },
  },
  direct: {
    label: "直接做：做完一轮",
    git: true,
    build: (w) => startDirect(w),
  },
  "direct-working": {
    label: "直接做：正在做，仓库有未提交的改动",
    build: (w) => {
      w.hold(TEAM, "agent")
      startDirect(w, { ...DEFAULT_SCRIPT, git: { ...DEFAULT_SCRIPT.git, warnings: [DIRTY] } })
    },
  },
  "direct-approval": {
    label: "直接做：请求运行命令",
    build: (w) =>
      startDirect(w, {
        ...DEFAULT_SCRIPT,
        solo: DEFAULT_SCRIPT.solo.map((t, i) => (i === 0 ? { ...t, asks: DEFAULT_SCRIPT.approval } : t)),
      }),
  },
  "direct-saved": {
    label: "直接做：已保存",
    git: true,
    build: (w) => {
      startDirect(w)
      saveDirect(w, "c3code/login-log")
    },
  },
  "direct-save-failed": {
    label: "直接做：没有保存成功",
    git: true,
    build: (w) => {
      startDirect(w)
      saveDirect(w, "main")
    },
  },
  "direct-refused": {
    label: "直接做：仓库不能用",
    git: true,
    build: (w) =>
      startDirect(w, {
        ...DEFAULT_SCRIPT,
        git: { ...DEFAULT_SCRIPT.git, refused: "this repository has no commit to start from" },
      }),
  },
  "direct-unconfirmed": {
    label: "直接做：没有审批的改动（dsh）",
    git: true,
    build: (w) =>
      startDirect(
        w,
        { ...DEFAULT_SCRIPT, unapproved: { task: { files: ["src/auth/login.ts"], tools: [], commands: [] } } },
        "dsh",
      ),
  },
  "direct-stopped": {
    label: "直接做：已停止",
    build: (w) => {
      w.hold(TEAM, "agent")
      startDirect(w)
      stop(w)
    },
  },
  "team-from-direct": {
    label: "从直接任务的改动开始的团队",
    git: true,
    build: (w) => {
      const source = "login-log"
      w.create(source, DEFAULT_SCRIPT)
      w.user({
        teamId: source,
        requestId: "source",
        command: { _tag: "StartDirect", task: DIRECT_TASK, provider: "claude" },
      })
      w.runUntilIdle()
      const commit = w.snapshot(source).team.git?.merge.commit
      if (commit == null) throw new Error("the direct task has no changes")
      w.create(TEAM, { ...DEFAULT_SCRIPT, approvalTask: null, questionTask: null })
      user(w, { _tag: "CreateTeam", goal: GOAL, lead: "claude", from: { team: source, commit } })
      approve(w)
      w.runUntilIdle()
    },
  },
  long: {
    label: "长对话（测量用）",
    git: true,
    build: (w) => {
      ready(w, { ...DEFAULT_SCRIPT, changes: { ...DEFAULT_SCRIPT.changes, backend: longChanges } })
      for (let i = 0; i < 2_000; i++) {
        w.user({
          teamId: TEAM,
          requestId: `long-${i}`,
          command: { _tag: "SendToLead", text: `第 ${i + 1} 条消息：请把限制的窗口和次数写进配置文件。` },
        })
        w.runUntilIdle()
      }
    },
  },
  stopping: {
    label: "正在停止",
    build: (w) => {
      needs(w)
      holdStops(w, ["lead", "w-backend", "w-tests"])
      stop(w)
    },
  },
  "stop-unknown": {
    label: "无法确认是否停止",
    build: (w) => {
      needs(w, { ...DEFAULT_SCRIPT, stopFinds: "unknown" })
      stop(w)
    },
  },
  stopped: { label: "已停止", build: (w) => (needs(w), stop(w)) },
  interrupted: {
    label: "重启后恢复",
    build: (w) => {
      needs(w)
      w.system(TEAM, { _tag: "Recover" })
      const { team } = w.snapshot(TEAM)
      for (const id of ["lead", "w-tests"]) {
        const launchId = team.agents[id]?.launchId
        if (launchId != null)
          w.system(TEAM, { _tag: "RecordEnd", agentId: id, launchId, confirmed: true, detail: NO_PROCESSES })
      }
    },
  },
  failed: {
    label: "失败",
    build: (w) => {
      create(w)
      holdWorkers(w)
      approve(w)
      w.runUntilIdle()
      const agent = w.snapshot(TEAM).team.agents["w-tests"]
      if (agent?.turn == null || agent.launchId === null) throw new Error("w-tests is not in a turn")
      w.system(TEAM, {
        _tag: "TurnEnded",
        agentId: "w-tests",
        launchId: agent.launchId,
        turnId: agent.turn.id,
        providerTurnId: agent.turn.providerTurnId,
        outcome: "failed",
      })
    },
  },
  fault: {
    label: "因限制停止",
    build: (w) => {
      needs(w)
      const launchId = w.snapshot(TEAM).team.agents["w-backend"]?.launchId
      if (launchId == null) throw new Error("w-backend has no launch")
      w.system(TEAM, { _tag: "RecordFault", agentId: "w-backend", launchId, reason: "forbidden-action" })
      w.runUntilIdle()
    },
  },
  terminal: {
    label: "在终端里运行的 agent",
    build: (w) => {
      const launchId = inTerminal(w, "installed")
      w.system(TEAM, {
        _tag: "RecordHook",
        agentId: "w-backend",
        launchId,
        at: w.clock(),
        fact: { _tag: "Prompt", session: "s1", prompt: "p1" },
      })
    },
  },
  "terminal-no-hooks": {
    label: "在终端里运行、没有装 hook 的 agent",
    build: (w) => void inTerminal(w, "not-installed"),
  },
  "terminal-question": {
    label: "终端 agent 的审批：两边都能回答",
    build: (w) =>
      asksInTerminal(
        w,
        { _tag: "Question", open: true },
        { command: "pnpm add rate-limiter-flexible", reason: "Install the rate limiter" },
      ),
  },
  "terminal-held": {
    label: "终端 agent 的审批：等 C3Code 回答",
    build: (w) =>
      asksInTerminal(
        w,
        { _tag: "Question", open: false },
        { kind: "file-change", tool: "apply_patch", files: ["src/auth/login.ts", "src/auth/limit.ts"] },
      ),
  },
  "terminal-guarded": {
    label: "终端 agent 要运行需要批准的命令",
    build: (w) =>
      asksInTerminal(w, { _tag: "Guarded", entry: "git push main" }, { command: "pnpm test && git push origin main" }),
  },
  unapproved: {
    label: "没有审批的操作（dsh）",
    build: (w) => {
      create(w, dshScript)
      w.hold(TEAM, "w-backend")
      approve(w)
      w.runUntilIdle()
      const launchId = w.snapshot(TEAM).team.agents["w-backend"]?.launchId
      if (launchId == null) throw new Error("w-backend has no launch")
      w.system(TEAM, {
        _tag: "RecordUnapproved",
        agentId: "w-backend",
        launchId,
        tool: "read",
        detail: "src/auth/login.ts",
      })
    },
  },
} satisfies Record<string, Scene>

export type SceneName = keyof typeof SCENES
export const SCENE_NAMES = Object.keys(SCENES) as ReadonlyArray<SceneName>
/** The scenes every check runs on. "long" is only measured (M7 plan criterion 12). */
export const CHECKED_SCENES = SCENE_NAMES.filter((name) => name !== "long")
export const GIT_SCENES = CHECKED_SCENES.filter((name) => (SCENES[name] as Scene).git === true)

/** A world in the given scene, with the background teams for the task list. */
export const buildScene = (name: SceneName, world = new MockWorld()): MockWorld => {
  background(world)
  ;(SCENES[name] as Scene).build(world)
  return world
}
