/**
 * A simulated C3Code for the interface: development and tests only, never in the built app.
 *
 * It runs M5's own rules (`decide` and `evolve` from apps/server/src/domain.ts, imported
 * read-only), so every event and every team state it produces is one the real server could
 * produce, and a command the real server would refuse is refused here too. What the server's
 * outbox and the agents would do is played by small scripted jobs.
 */
import {
  type Actor,
  type AgentCommand,
  type ApprovalRequest,
  type Command,
  type Event,
  type Intent,
  type Plan,
  type Provider,
  type SystemCommand,
  type Team,
  SUPPORTED_MCP,
  toolsForRole,
} from "@c3code/contracts"
import { decide, emptyTeam, evolve } from "../../server/src/domain.ts"
import type { CommandOutcome, Entry, Request } from "../src/data/backend.ts"
import type { FileChange, GitAction, GitView } from "../src/data/gitShapes.ts"
import { CAPABILITIES } from "./providers.ts"

const context = { capabilities: (provider: Provider) => CAPABILITIES[provider] }

/** How the simulated agents of one team behave. */
export interface Script {
  readonly plan: Plan
  /** Proposed after the user asks for changes. */
  readonly revisedPlan: Plan
  /** The task whose worker asks for approval to run a command first. */
  readonly approvalTask: string | null
  readonly approval: ApprovalRequest
  /** The task whose worker asks the lead a question; the lead passes it to the user. */
  readonly questionTask: string | null
  readonly question: string
  readonly escalation: string
  readonly results: Readonly<Record<string, string>>
  readonly review: { readonly verdict: "no-issues" | "issues"; readonly summary: string }
  readonly changes: Readonly<Record<string, ReadonlyArray<FileChange>>>
  readonly outside: Readonly<Record<string, ReadonlyArray<string>>>
  /** The Git side (M6 shapes). */
  readonly git: {
    readonly repo: string
    readonly branch: string
    readonly uncommitted: number
    readonly conflict: boolean
    readonly reviewStale: boolean
  }
  /** What a stop finds: nothing running, or processes it cannot account for. */
  readonly stopFinds: "nothing" | "unknown"
}

interface TeamRecord {
  events: Array<Entry>
  team: Team
  script: Script
  launches: number
  turns: number
  git: { conflictConfirmed: boolean; outsideAccepted: Set<string>; saved: string | null }
}

type Job = { readonly teamId: string; readonly agentId: string | null; readonly run: () => void }

export const NO_PROCESSES = "no running processes were found"

const isoClock = (start: number, step: number) => {
  let tick = 0
  return () => new Date(start + step * tick++).toISOString()
}

export class MockWorld {
  private readonly teams = new Map<string, TeamRecord>()
  private readonly listeners = new Map<string, Set<(entry: Entry) => void>>()
  private readonly jobs: Array<Job> = []
  /** Agents (`teamId/agentId`) whose next steps wait until released. */
  private readonly holding = new Set<string>()
  private readonly held: Array<Job> = []
  /** Called whenever there is new work, so a timer can run it (the browser driver). */
  onWork: (() => void) | null = null
  clock: () => string

  constructor(clock: () => string = isoClock(Date.UTC(2026, 11, 6, 1, 0, 0), 7_000)) {
    this.clock = clock
  }

  // ---- reading --------------------------------------------------------------

  teamIds(): ReadonlyArray<string> {
    return [...this.teams.keys()]
  }

  snapshot(teamId: string): { seq: number; team: Team } {
    const record = this.teams.get(teamId)
    if (record === undefined) return { seq: 0, team: emptyTeam }
    return { seq: record.events.at(-1)?.seq ?? 0, team: record.team }
  }

  entries(teamId: string, afterSeq = 0): ReadonlyArray<Entry> {
    return (this.teams.get(teamId)?.events ?? []).filter((e) => e.seq > afterSeq)
  }

  watch(teamId: string, listener: (entry: Entry) => void): () => void {
    const set = this.listeners.get(teamId) ?? new Set()
    set.add(listener)
    this.listeners.set(teamId, set)
    return () => set.delete(listener)
  }

  git(teamId: string): GitView | null {
    const record = this.teams.get(teamId)
    if (record === undefined) return null
    const { team, script, git } = record
    const approved = team.approved?.plan.tasks ?? []
    const done = approved.filter((t) => Object.hasOwn(team.results, t.taskId))
    const changes = done.flatMap((t) => script.changes[t.taskId] ?? [])
    const allDone = approved.length > 0 && done.length === approved.length
    const conflicted = allDone && script.git.conflict && !git.conflictConfirmed
    return {
      project: { repo: script.git.repo, branch: script.git.branch, uncommitted: script.git.uncommitted },
      changes,
      merged: allDone && !conflicted ? changes : null,
      conflict: conflicted
        ? {
            path: "src/auth/login.ts",
            sides: approved.map((t) => ({
              taskId: t.taskId,
              text:
                t.taskId === approved[0]?.taskId
                  ? "await limitLogin(input.account, request.ip)"
                  : "await rateLimit.check(input.account)",
            })),
            proposal: "保留 limitLogin(account, ip)，测试改为调用它。",
          }
        : null,
      reviewStale: script.git.reviewStale,
      saved: git.saved === null ? null : { branch: git.saved },
    }
  }

  // ---- the user's commands ----------------------------------------------------

  /** A user request, as the server's `Command` RPC handles it. */
  user(request: Request): CommandOutcome {
    const { teamId, command } = request
    if (command._tag === "RecheckAgent") return this.recheck(teamId, command.agentId)
    if (command._tag === "CreateTeam" && !this.teams.has(teamId)) this.create(teamId, DEFAULT_SCRIPT)
    const record = this.teams.get(teamId)
    if (record === undefined) return { ok: false, reason: "no such team" }
    const decision = decide(record.team, { _tag: "User" }, command, context)
    if (decision._tag === "Rejected") return { ok: false, reason: decision.reason }
    this.commit(teamId, decision.events, decision.intents)
    return { ok: true, result: decision.result }
  }

  gitCommand(teamId: string, action: GitAction): CommandOutcome {
    const record = this.teams.get(teamId)
    if (record === undefined) return { ok: false, reason: "no such team" }
    const view = this.git(teamId)
    switch (action._tag) {
      case "ConfirmConflictProposal":
        if (view?.conflict === null) return { ok: false, reason: "there is no conflict" }
        record.git.conflictConfirmed = true
        break
      case "AcceptOutside":
        record.git.outsideAccepted.add(action.taskId)
        break
      case "SaveBranch":
        if (view?.merged === null) return { ok: false, reason: "there is no merged result yet" }
        if (record.git.saved !== null) return { ok: false, reason: "already saved" }
        if (action.branch === record.script.git.branch) return { ok: false, reason: "the branch already exists" }
        record.git.saved = action.branch
        break
    }
    return { ok: true, result: { ok: true } }
  }

  private recheck(teamId: string, agentId: string): CommandOutcome {
    const record = this.teams.get(teamId)
    const agent = record?.team.agents[agentId]
    if (record === undefined || agent === undefined) return { ok: false, reason: "no such agent" }
    if (agent.process !== "unknown" || agent.launchId === null) return { ok: true, result: { ok: true } }
    this.system(teamId, { _tag: "RecordEnd", agentId, launchId: agent.launchId, confirmed: true, detail: NO_PROCESSES })
    return { ok: true, result: { ok: true } }
  }

  // ---- building scenes ----------------------------------------------------------

  create(teamId: string, script: Script): void {
    this.teams.set(teamId, {
      events: [],
      team: emptyTeam,
      script,
      launches: 0,
      turns: 0,
      git: { conflictConfirmed: false, outsideAccepted: new Set(), saved: null },
    })
  }

  /** A system command, as the server's outbox or supervisor would send it. Throws if refused. */
  system(teamId: string, command: SystemCommand): unknown {
    return this.apply(teamId, { _tag: "System" }, command)
  }

  /** An agent's MCP command from its current launch. Throws if refused. */
  agent(teamId: string, agentId: string, command: AgentCommand): unknown {
    const agent = this.record(teamId).team.agents[agentId]
    if (agent?.launchId == null) throw new Error(`${agentId} is not running`)
    return this.apply(teamId, { _tag: "Agent", agentId, launchId: agent.launchId }, command)
  }

  hold(teamId: string, agentId: string): void {
    this.holding.add(`${teamId}/${agentId}`)
  }

  release(teamId: string, agentId: string): void {
    this.holding.delete(`${teamId}/${agentId}`)
    for (let i = 0; i < this.held.length;) {
      const job = this.held[i]!
      if (job.teamId === teamId && job.agentId === agentId) {
        this.held.splice(i, 1)
        this.jobs.push(job)
      } else i++
    }
    if (this.jobs.length > 0) this.onWork?.()
  }

  /** Runs one waiting job. Returns false when there is nothing to run. */
  step(): boolean {
    const job = this.jobs.shift()
    if (job === undefined) return false
    if (job.agentId !== null && this.holding.has(`${job.teamId}/${job.agentId}`)) {
      this.held.push(job)
      return true
    }
    job.run()
    return true
  }

  runUntilIdle(limit = 500): void {
    for (let i = 0; this.step(); i++) if (i > limit) throw new Error("the simulated team does not settle")
  }

  hasWork(): boolean {
    return this.jobs.length > 0
  }

  // ---- internals ---------------------------------------------------------------

  private record(teamId: string): TeamRecord {
    const record = this.teams.get(teamId)
    if (record === undefined) throw new Error(`no team ${teamId}`)
    return record
  }

  private apply(teamId: string, actor: Actor, command: Command): unknown {
    const record = this.record(teamId)
    const decision = decide(record.team, actor, command, context)
    if (decision._tag === "Rejected") throw new Error(`${command._tag} refused: ${decision.reason}`)
    this.commit(teamId, decision.events, decision.intents)
    return decision.result
  }

  private commit(teamId: string, events: ReadonlyArray<Event>, intents: ReadonlyArray<Intent>): void {
    const record = this.record(teamId)
    for (const event of events) {
      const entry: Entry = { seq: (record.events.at(-1)?.seq ?? 0) + 1, event, at: this.clock() }
      record.events.push(entry)
      record.team = evolve(record.team, event)
      for (const listener of this.listeners.get(teamId) ?? []) listener(entry)
    }
    for (const intent of intents) this.schedule(teamId, intent)
  }

  private schedule(teamId: string, intent: Intent): void {
    const agentId = "agentId" in intent ? intent.agentId : null
    const later = (run: () => void, owner: string | null = agentId) => {
      this.jobs.push({ teamId, agentId: owner, run })
      this.onWork?.()
    }
    switch (intent._tag) {
      case "StartLaunch":
        return later(() => this.launch(teamId, intent.agentId), null)
      case "SendTurn":
        // The turn starts even while the agent is held; only its reaction waits.
        return later(() => this.turn(teamId, intent.agentId, intent.launchId), null)
      case "AnswerApproval": {
        const approval = this.record(teamId).team.approvals.find((a) => a.id === intent.approvalId)
        if (approval === undefined) return
        return later(() => this.answered(teamId, approval.id), approval.agentId)
      }
      case "StopLaunch":
        return later(() => this.stopped(teamId, intent.agentId, intent.launchId))
      case "CheckScope": {
        const { script } = this.record(teamId)
        const changed = (script.changes[intent.taskId] ?? []).map((c) => c.path)
        const outside = [...(script.outside[intent.taskId] ?? [])]
        return later(() => this.system(teamId, { _tag: "RecordScope", taskId: intent.taskId, changed, outside }), null)
      }
    }
  }

  private launch(teamId: string, agentId: string): void {
    const record = this.record(teamId)
    const agent = record.team.agents[agentId]
    if (agent?.process !== "requested" || record.team.status !== "active") return
    const launchId = `l${++record.launches}`
    this.system(teamId, { _tag: "BeginLaunch", agentId, launchId, tokenHash: "simulated" })
    this.system(teamId, {
      _tag: "RecordProcess",
      agentId,
      launchId,
      pid: 40_000 + record.launches,
      startTime: this.clock(),
    })
    if (agent.taskId !== null) {
      this.system(teamId, {
        _tag: "RecordWorktree",
        agentId,
        path: `/tmp/c3code/worktrees/${agentId}`,
        branch: `c3code/${agentId}`,
        base: "4f2a9c1",
      })
    }
    this.system(teamId, {
      _tag: "RecordReady",
      agentId,
      launchId,
      sessionId: `s-${agentId}-${launchId}`,
      tools: toolsForRole(agent.role),
      mcpVersion: SUPPORTED_MCP[0]!,
    })
  }

  private turn(teamId: string, agentId: string, launchId: string): void {
    const record = this.record(teamId)
    const turnId = `t${++record.turns}`
    let messages: ReadonlyArray<{ kind: string; body: unknown }>
    try {
      messages = this.system(teamId, { _tag: "BeginTurn", agentId, launchId, turnId }) as typeof messages
    } catch {
      return // The moment passed (stopped, paused or nothing to send), as the real executor finds.
    }
    this.system(teamId, { _tag: "TurnStarted", agentId, launchId, turnId, providerTurnId: `p-${turnId}` })
    this.jobs.push({ teamId, agentId, run: () => this.react(teamId, agentId, messages) })
    this.onWork?.()
  }

  private endTurn(teamId: string, agentId: string, outcome: "completed" | "failed" = "completed"): void {
    const agent = this.record(teamId).team.agents[agentId]
    if (agent?.turn == null || agent.launchId === null) return
    this.system(teamId, {
      _tag: "TurnEnded",
      agentId,
      launchId: agent.launchId,
      turnId: agent.turn.id,
      providerTurnId: agent.turn.providerTurnId,
      outcome,
    })
  }

  /** What a simulated agent does with the messages of one turn. */
  private react(teamId: string, agentId: string, messages: ReadonlyArray<{ kind: string; body: unknown }>): void {
    const record = this.record(teamId)
    const { script } = record
    const agent = record.team.agents[agentId]
    // A stopping team refuses agent commands; the simulated agent simply stays quiet.
    if (record.team.status !== "active" || agent === undefined || agent.process !== "running" || agent.turn === null)
      return
    const act = (command: AgentCommand) => this.agent(teamId, agentId, command)
    for (const message of messages) {
      const team = this.record(teamId).team
      const body = (message.body ?? {}) as Record<string, unknown>
      if (agent.role === "lead") {
        if (message.kind === "goal") act({ _tag: "ProposePlan", plan: script.plan })
        if (message.kind === "plan-rejected") act({ _tag: "ProposePlan", plan: script.revisedPlan })
        if (message.kind === "plan-approved") {
          for (const task of team.approved?.plan.tasks ?? []) act({ _tag: "AssignTask", taskId: task.taskId })
        }
        if (message.kind === "question" && typeof body.questionId === "string") {
          act({ _tag: "AskUser", questionId: body.questionId, text: script.escalation })
        }
        if (message.kind === "result") {
          const tasks = team.approved?.plan.tasks ?? []
          const reviewer = team.approved?.plan.reviewer ?? null
          if (reviewer !== null && tasks.every((t) => Object.hasOwn(team.results, t.taskId))) {
            act({ _tag: "StartReview" })
          }
        }
      } else if (agent.role === "reviewer") {
        if (message.kind === "review-request" || message.kind === "continue") {
          act({ _tag: "SubmitReview", ...script.review })
        }
      } else {
        const taskId = agent.taskId ?? ""
        const submit = () => {
          if (!Object.hasOwn(this.record(teamId).team.results, taskId)) {
            act({ _tag: "SubmitResult", summary: script.results[taskId] ?? "已交付。" })
          }
        }
        if (message.kind === "task") {
          if (taskId === script.approvalTask && agent.launchId !== null) {
            // Waits in this turn until the user answers.
            this.system(teamId, {
              _tag: "RequestApproval",
              agentId,
              launchId: agent.launchId,
              key: `k-${taskId}`,
              request: script.approval,
            })
            return
          }
          if (taskId === script.questionTask) act({ _tag: "AskLead", text: script.question })
          else submit()
        }
        if (message.kind === "answer" || message.kind === "continue") submit()
      }
    }
    this.endTurn(teamId, agentId)
  }

  private answered(teamId: string, approvalId: string): void {
    const record = this.record(teamId)
    const approval = record.team.approvals.find((a) => a.id === approvalId)
    const agent = approval === undefined ? undefined : record.team.agents[approval.agentId]
    if (approval === undefined || agent === undefined || agent.launchId !== approval.launchId) return
    if (agent.process !== "running" || agent.turn === null) return
    const taskId = agent.taskId ?? ""
    if (approval.state === "approved") {
      this.system(teamId, {
        _tag: "RecordActionDone",
        agentId: agent.id,
        launchId: approval.launchId,
        key: approval.key,
      })
      this.agent(teamId, agent.id, { _tag: "SubmitResult", summary: record.script.results[taskId] ?? "已交付。" })
    } else if (approval.state === "denied") {
      this.system(teamId, { _tag: "RecordDenial", agentId: agent.id, launchId: approval.launchId })
      this.agent(teamId, agent.id, {
        _tag: "SubmitResult",
        summary: "没有运行这条命令，按你的说明改用了其他做法。",
      })
    }
    this.endTurn(teamId, agent.id)
  }

  private stopped(teamId: string, agentId: string, launchId: string): void {
    const { script } = this.record(teamId)
    const unknown = script.stopFinds === "unknown"
    this.system(teamId, {
      _tag: "RecordEnd",
      agentId,
      launchId,
      confirmed: !unknown,
      detail: unknown ? "a process that may belong to this agent is still running" : NO_PROCESSES,
    })
  }
}

// ---- the default script: the prototype's login rate limit -------------------------------

const diff = (taskId: string, path: string, lines: ReadonlyArray<[FileChange["lines"][number]["kind"], string]>) => ({
  taskId,
  path,
  lines: lines.map(([kind, text]) => ({ kind, text })),
})

export const GOAL = "给登录接口加上速率限制：同一个账号或 IP 每分钟最多 5 次，超过时返回 429。"

const PLAN: Plan = {
  tasks: [
    {
      taskId: "backend",
      goal: "在登录接口加上速率限制",
      scope: ["src/auth/**"],
      doneWhen: "超过限制时返回 429 和 Retry-After",
      provider: "claude",
    },
    {
      taskId: "tests",
      goal: "为速率限制写测试",
      scope: ["test/auth/**"],
      doneWhen: "覆盖账号、IP 和时间窗口重置",
      provider: "codex",
    },
  ],
  reviewer: "codex",
}

export const DEFAULT_SCRIPT: Script = {
  plan: PLAN,
  revisedPlan: {
    ...PLAN,
    tasks: PLAN.tasks.map((t) => (t.taskId === "tests" ? { ...t, doneWhen: `${t.doneWhen}，并测试 Retry-After` } : t)),
  },
  approvalTask: "backend",
  approval: {
    kind: "command",
    tool: "Bash",
    command: "pnpm test -- test/auth/login.test.ts",
    cwd: "/tmp/c3code/worktrees/w-backend",
    reason: "运行登录接口的现有测试，确认改动没有破坏它们。",
    files: null,
  },
  questionTask: "tests",
  question: "次数按账号计算，还是按 IP 计算？",
  escalation: "测试想知道：次数按账号计算，还是按 IP 计算？原始需求里写的是「账号或 IP」，两者都算还是任一个？",
  results: {
    backend: "已在登录接口加上速率限制，超过时返回 429 和 Retry-After。",
    tests: "新增了 6 个测试，覆盖账号、IP 和时间窗口重置。测试 agent 表示这些测试已通过。",
  },
  review: { verdict: "no-issues", summary: "检查了合并后的版本，没有发现新的问题。" },
  changes: {
    backend: [
      diff("backend", "src/auth/login.ts", [
        ["ctx", "export async function login(input, request) {"],
        ["add", "  await limitLogin(input.account, request.ip)"],
        ["ctx", "  const user = await findUser(input.account)"],
      ]),
      diff("backend", "src/auth/rate-limit.ts", [["add", "export async function limitLogin(account, ip) { … }"]]),
    ],
    tests: [
      diff("tests", "test/auth/rate-limit.test.ts", [
        ["add", "it('returns 429 after 5 attempts', async () => { … })"],
        ["add", "it('resets after one minute', async () => { … })"],
      ]),
    ],
  },
  outside: {},
  git: { repo: "~/code/shop-api", branch: "main", uncommitted: 0, conflict: false, reviewStale: false },
  stopFinds: "nothing",
}
