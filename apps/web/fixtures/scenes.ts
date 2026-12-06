/**
 * The scenes the interface is built and tested against: the prototype's 10, and the states
 * the prototype did not show (ui-design section 8). Each is reached by playing commands
 * through M5's own rules (world.ts), so no scene is a state the server could not be in.
 */
import { DEFAULT_SCRIPT, GOAL, MockWorld, NO_PROCESSES, type Script } from "./world.ts"

export const TEAM = "login-limit"
/** Two older teams, so the task list has something in each group. */
const OTHERS = { done: "docs-typos", active: "cache-headers" }

export interface Scene {
  readonly label: string
  /** True when the scene needs the Git layer (M6) to be real. */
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
  const pending = world.snapshot(team).team.pending
  if (pending === null) throw new Error("no plan to approve")
  world.user({
    teamId: team,
    requestId: `${team}-approve-${pending.version}`,
    command: { _tag: "DecidePlan", version: pending.version, approve: true, note: null },
  })
}

const holdWorkers = (world: MockWorld) => {
  world.hold(TEAM, "w-backend")
  world.hold(TEAM, "w-tests")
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
  create(world, DEFAULT_SCRIPT, OTHERS.active)
}

const dshScript: Script = {
  ...DEFAULT_SCRIPT,
  plan: {
    ...DEFAULT_SCRIPT.plan,
    tasks: DEFAULT_SCRIPT.plan.tasks.map((t) => (t.taskId === "backend" ? { ...t, provider: "dsh" } : t)),
  },
}

export const SCENES = {
  empty: { label: "新任务", build: () => {} },
  plan: { label: "确认计划", build: (w) => create(w) },
  "plan-dsh": { label: "确认计划（有 dsh）", build: (w) => create(w, dshScript) },
  "plan-dirty": {
    label: "确认计划（有未提交的改动）",
    git: true,
    build: (w) => create(w, { ...DEFAULT_SCRIPT, git: { ...DEFAULT_SCRIPT.git, uncommitted: 3 } }),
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
  ready: {
    label: "等你确认",
    git: true,
    build: (w) => {
      needs(w)
      decideAll(w)
    },
  },
  conflict: {
    label: "有冲突",
    git: true,
    build: (w) => {
      needs(w, { ...DEFAULT_SCRIPT, git: { ...DEFAULT_SCRIPT.git, conflict: true } })
      decideAll(w)
    },
  },
  "review-stale": {
    label: "审阅已过期",
    git: true,
    build: (w) => {
      needs(w, { ...DEFAULT_SCRIPT, git: { ...DEFAULT_SCRIPT.git, reviewStale: true } })
      decideAll(w)
    },
  },
  outside: {
    label: "超出范围",
    git: true,
    build: (w) => {
      needs(w, { ...DEFAULT_SCRIPT, outside: { tests: ["package.json"] } })
      decideAll(w)
    },
  },
  saved: {
    label: "已保存",
    git: true,
    build: (w) => {
      needs(w)
      decideAll(w)
      w.gitCommand(TEAM, { _tag: "SaveBranch", branch: "c3code/login-limit" })
    },
  },
  stopping: {
    label: "正在停止",
    build: (w) => {
      needs(w)
      for (const id of ["lead", "w-backend", "w-tests"]) w.hold(TEAM, id)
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

/** A world in the given scene, with the background teams for the task list. */
export const buildScene = (name: SceneName, world = new MockWorld()): MockWorld => {
  background(world)
  ;(SCENES[name] as Scene).build(world)
  return world
}
