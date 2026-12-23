/**
 * A simulated C3Code for the interface: development and tests only, never in the built app.
 *
 * It runs the server's own rules (`decide` and `evolve` from packages/core/,
 * imported read-only), with the Git layer on (M6), so every event and every team state it
 * produces is one the real server could produce, and a command the real server would refuse
 * is refused here too. What the server's outbox, its Git steps and the agents would do is
 * played by small scripted jobs. Commits are made-up ids; no repository is touched.
 */
import { MockHooks } from "./hooks.ts"
import { MockTerminal } from "./terminal.ts"
import {
  type Actor,
  type AgentCommand,
  type ApprovalRequest,
  type ChangesView,
  type Command,
  type Event,
  type GitWarning,
  type HookSetup,
  type Intent,
  type Plan,
  type Provider,
  type SystemCommand,
  type Team,
  type Unapproved,
  PROCESS_DETAIL,
  SAVE_BRANCH_REASON,
  SUPPORTED_MCP,
  toolsForRole,
} from "@c3code/contracts"
import { decide, directInspection, emptyTeam, evolve, snapshotDue, SOLO_AGENT, SOLO_TASK } from "@c3code/core"
import { taskGit, wantedMerge } from "@c3code/core/git"
import type { CommandOutcome, Entry, Request } from "../src/data/backend.ts"
import { CAPABILITIES } from "./providers.ts"

const context = { capabilities: (provider: Provider) => CAPABILITIES[provider], git: true }

/** One file a task changes, as lines of a unified diff. */
export interface FileChange {
  readonly path: string
  readonly lines: ReadonlyArray<{ readonly kind: "add" | "del" | "ctx"; readonly text: string }>
}

/** How the simulated agents and the simulated repository of one team behave. */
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
  /** Changes a `cooperative` agent made without a matching approval, found when its task is recorded. */
  readonly unapproved: Readonly<Record<string, Unapproved>>
  /** The repository, as M6's Git steps would find it. */
  readonly git: {
    readonly refused: string | null
    readonly warnings: ReadonlyArray<GitWarning>
    /** The task whose first delivery cannot be merged onto the tasks before it. */
    readonly conflictTask: string | null
    readonly conflict: ReadonlyArray<{
      readonly path: string
      readonly base: string
      readonly ours: string
      readonly theirs: string
    }>
    readonly proposal: string
    /** How many times the user's resolution still has conflict markers. */
    readonly markersLeft?: number
    /** O8: the worker hands its first conflict rework back with the markers still there. */
    readonly reworkLeavesMarkers?: boolean
    /** Files the merged result adds; saving needs the user to confirm them. */
    readonly newFiles: ReadonlyArray<string>
    /** Branches that exist already, so saving to them fails. */
    readonly branches: ReadonlyArray<string>
    /** Files changed in the review worktree during the review (voids it). */
    readonly reviewChanged: ReadonlyArray<string>
  }
  /** v0.1.2, a direct task: what its agent does in each turn. A turn after the last does nothing new. */
  readonly solo: ReadonlyArray<SoloTurn>
  /** What a stop finds: nothing running, or processes it cannot account for. */
  readonly stopFinds: "nothing" | "unknown"
}

export interface SoloTurn {
  readonly says: string
  readonly changes: ReadonlyArray<FileChange>
  readonly newFiles: ReadonlyArray<string>
  /** Asks first, and works once the user answered. */
  readonly asks?: ApprovalRequest
}

interface TeamRecord {
  events: Array<Entry>
  team: Team
  script: Script
  launches: number
  turns: number
  /** v0.1.2: how many of `script.solo` the agent has done. */
  soloTurns: number
}

type Job = { readonly teamId: string; readonly agentId: string | null; readonly run: () => void }

export const NO_PROCESSES = PROCESS_DETAIL.noneFound

const isoClock = (start: number, step: number) => {
  let tick = 0
  return () => new Date(start + step * tick++).toISOString()
}

let commits = 0
/** A made-up commit id in git's form, different every time (a simple mixing of a counter). */
const commit = () => {
  let x = ++commits * 0x9e3779b1
  let hex = ""
  while (hex.length < 40) {
    x = Math.imul(x ^ (x >>> 15), 0x2c1b3c6d) >>> 0
    hex += x.toString(16).padStart(8, "0")
  }
  return hex.slice(0, 40)
}

const diffText = (changes: ReadonlyArray<FileChange>, added: ReadonlyArray<string>): string =>
  changes
    .map((c) => {
      const fresh = added.includes(c.path)
      const before = c.lines.filter((l) => l.kind !== "add").length
      const after = c.lines.filter((l) => l.kind !== "del").length
      const head = [
        `diff --git a/${c.path} b/${c.path}`,
        ...(fresh ? ["new file mode 100644", "--- /dev/null"] : [`--- a/${c.path}`]),
        `+++ b/${c.path}`,
        `@@ -${fresh ? 0 : 1},${before} +1,${after} @@`,
      ]
      const body = c.lines.map((l) => `${l.kind === "add" ? "+" : l.kind === "del" ? "-" : " "}${l.text}`)
      return [...head, ...body].join("\n")
    })
    .join("\n")

const text = (value: string) => ({ text: value, truncated: false, binary: false })

export class MockWorld {
  private readonly teams = new Map<string, TeamRecord>()
  private readonly listeners = new Map<string, Set<(entry: Entry) => void>>()
  private readonly jobs: Array<Job> = []
  /** Agents (`teamId/agentId`) whose next steps wait until released. */
  private readonly holding = new Set<string>()
  private readonly held: Array<Job> = []
  /** How many files each direct task's last snapshot was made of. */
  private readonly soloSeen = new Map<string, number>()
  /** Called whenever there is new work, so a timer can run it (the browser driver). */
  onWork: (() => void) | null = null
  /** O2: simulated terminals, by "team/agent". */
  readonly hooks = new MockHooks()
  readonly terminals = new Map<string, MockTerminal>()
  /** O4: the agents that start in a terminal, by "team/agent", and whether their hooks are installed. */
  readonly terminalAgents = new Map<string, HookSetup>()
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

  /** What M6's `GetChanges` would read from the repository. */
  changes(teamId: string): ChangesView | null {
    const record = this.teams.get(teamId)
    const git = record?.team.git ?? null
    if (record === undefined || git === null) return null
    const { script } = record
    const merged = git.merge.entries.map((e) => e.taskId)
    const mine = merged.flatMap((taskId) =>
      (record.team.mode === "direct" ? this.soloWork(teamId).changes : (script.changes[taskId] ?? [])).map((c) => ({
        tasks: [taskId],
        c,
      })),
    )
    // Started from a direct task: its changes are part of what is saved.
    const { from } = record.team
    const earlier = from === undefined ? [] : this.soloWork(from.team).changes.map((c) => ({ tasks: [], c }))
    const changes = [...earlier, ...mine]
    const conflict = git.merge.conflict
    return {
      base: from?.base ?? git.base,
      commit: git.merge.commit,
      files: changes.map(({ tasks, c }) => ({
        path: c.path,
        status: git.merge.newFiles.includes(c.path) ? "A" : "M",
        tasks,
      })),
      diff: diffText(
        changes.map(({ c }) => c),
        git.merge.newFiles,
      ),
      truncated: false,
      conflict:
        conflict === null
          ? null
          : script.git.conflict
              .filter((f) => conflict.files.includes(f.path))
              .map((f) => ({ path: f.path, base: text(f.base), ours: text(f.ours), theirs: text(f.theirs) })),
    }
  }

  /** What a direct task's agent has changed so far: a later turn's version of a file replaces an earlier one. */
  private soloWork(teamId: string): { changes: ReadonlyArray<FileChange>; newFiles: ReadonlyArray<string> } {
    const { script, soloTurns } = this.record(teamId)
    const done = script.solo.slice(0, soloTurns)
    const files = new Map(done.flatMap((t) => t.changes).map((c) => [c.path, c]))
    return { changes: [...files.values()], newFiles: [...new Set(done.flatMap((t) => t.newFiles))] }
  }

  // ---- the user's commands ----------------------------------------------------

  /** A user request, as the server's `Command` RPC handles it. */
  user(request: Request): CommandOutcome {
    const { teamId, command } = request
    if (command._tag === "RecheckAgent") return this.recheck(teamId, command.agentId)
    const starts = command._tag === "CreateTeam" || command._tag === "StartDirect"
    if (starts && !this.teams.has(teamId)) this.create(teamId, DEFAULT_SCRIPT)
    const record = this.teams.get(teamId)
    if (record === undefined) return { ok: false, reason: "no such team" }
    const from = command._tag === "CreateTeam" ? command.from : undefined
    const source = from === undefined ? undefined : this.snapshot(from.team).team
    const decision = decide(record.team, { _tag: "User" }, command, { ...context, source })
    if (decision._tag === "Rejected" && !record.team.exists) this.teams.delete(teamId)
    if (decision._tag === "Rejected") return { ok: false, reason: decision.reason }
    this.commit(teamId, decision.events, decision.intents)
    return { ok: true, result: decision.result }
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
    this.teams.set(teamId, { events: [], team: emptyTeam, script, launches: 0, turns: 0, soloTurns: 0 })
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

  runUntilIdle(limit = 5_000): void {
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
    const later = (run: () => void, owner: string | null) => {
      this.jobs.push({ teamId, agentId: owner, run })
      this.onWork?.()
    }
    const team = () => this.record(teamId).team
    const { script } = this.record(teamId)
    switch (intent._tag) {
      case "StartLaunch":
        return later(() => this.launch(teamId, intent.agentId), null)
      case "SendTurn":
        // The turn starts even while the agent is held; only its reaction waits.
        return later(() => this.turn(teamId, intent.agentId, intent.launchId), null)
      case "AnswerApproval": {
        const approval = team().approvals.find((a) => a.id === intent.approvalId)
        if (approval === undefined) return
        return later(() => this.answered(teamId, approval.id), approval.agentId)
      }
      case "StopLaunch":
        // Held under its own key, so a scene can keep the team "stopping".
        return later(() => this.stopped(teamId, intent.agentId, intent.launchId), `stop:${intent.agentId}`)
      case "FinishLaunch":
        return later(() => {
          const agent = team().agents[intent.agentId]
          if (agent?.launchId !== intent.launchId || agent.process !== "running") return
          this.system(teamId, {
            _tag: "RecordEnd",
            agentId: intent.agentId,
            launchId: intent.launchId,
            confirmed: true,
            detail: NO_PROCESSES,
          })
        }, intent.agentId)
      case "InspectRepo":
        return later(() => {
          if (team().pending?.version !== intent.version && directInspection(team()) !== intent.version) return
          this.system(teamId, {
            _tag: "RecordInspection",
            version: intent.version,
            head: script.git.refused === null ? (team().from?.commit ?? commit()) : null,
            refused: script.git.refused,
            warnings: script.git.warnings,
            configHash: "simulated",
          })
        }, null)
      case "CheckScope":
        return later(
          () => (team().mode === "direct" ? this.snapshotSolo(teamId) : this.recordTask(teamId, intent.taskId)),
          null,
        )
      case "MergeTasks":
        return later(() => this.merge(teamId), null)
      case "PrepareRework":
        return later(() => {
          const task = taskGit(team().git!, intent.taskId)
          if (task.prepare !== "conflict") return
          this.system(teamId, { _tag: "RecordReworkPrepared", taskId: intent.taskId, attempt: task.attempt })
        }, null)
      case "PrepareConflict":
        return later(() => {
          const conflict = team().git?.merge.conflict ?? null
          if (conflict === null || conflict.path !== null) return
          this.system(teamId, {
            _tag: "RecordConflictWorktree",
            at: conflict.at,
            path: `/tmp/c3code/conflicts/${teamId}`,
          })
        }, null)
      case "RecordResolution":
        return later(() => {
          const { request } = intent
          const git = this.record(teamId).script.git
          const left = request <= (git.markersLeft ?? 0)
          const markers = left ? git.conflict.map((f) => f.path) : []
          this.system(teamId, { _tag: "RecordResolution", request, commit: left ? null : commit(), markers })
        }, null)
      case "PrepareReview":
        // Held under its own key, so a scene can keep a review "stale".
        return later(() => {
          if (team().git?.merge.commit !== intent.commit) return
          this.system(teamId, {
            _tag: "RecordReviewWorktree",
            commit: intent.commit,
            path: `/tmp/c3code/review/${teamId}`,
          })
        }, "git:review")
      case "CheckReview":
        return later(() => {
          this.system(teamId, { _tag: "RecordReviewCheck", commit: intent.commit, changed: script.git.reviewChanged })
        }, "git:review")
      case "SaveBranch":
        return later(() => {
          const git = team().git
          const save = git?.save ?? null
          if (git === null || save === null || save.request !== intent.request || git.merge.commit === null) return
          if (script.git.branches.includes(save.branch) && git.saved?.branch !== save.branch) {
            this.system(teamId, {
              _tag: "RecordSaveFailed",
              request: save.request,
              reason: SAVE_BRANCH_REASON.exists(save.branch),
              uncertain: false,
            })
          } else {
            this.system(teamId, {
              _tag: "RecordSave",
              request: save.request,
              branch: save.branch,
              commit: team().mode === "direct" ? commit() : git.merge.commit,
              moved: false,
            })
          }
        }, null)
    }
  }

  /** v0.1.2: what a direct task's agent changed so far, after one of its turns. */
  private snapshotSolo(teamId: string): void {
    const { team, script } = this.record(teamId)
    const task = taskGit(team.git!, SOLO_TASK)
    if (!snapshotDue(team)) return
    const { changes, newFiles } = this.soloWork(teamId)
    const before = task.record?.changed.length ?? 0
    const changed = changes.map((c) => c.path)
    const same = task.record !== null && before === changed.length && this.soloSeen.get(teamId) === changes.length
    this.soloSeen.set(teamId, changes.length)
    this.system(teamId, {
      _tag: "RecordSnapshot",
      attempt: task.attempt,
      commit: same ? task.record!.commit : changed.length === 0 ? team.git!.base! : commit(),
      changed,
      unapproved:
        team.agents[SOLO_AGENT]!.capabilities.gateStrength === "cooperative"
          ? (script.unapproved[SOLO_TASK] ?? { files: [], tools: [], commands: [] })
          : null,
      newFiles,
      newFilesComplete: true,
    })
  }

  /** M6's record of a delivered task: its worktree as a commit, and what it changed. */
  private recordTask(teamId: string, taskId: string): void {
    const { team, script } = this.record(teamId)
    const git = team.git
    if (git === null || !Object.hasOwn(team.results, taskId)) return
    const task = taskGit(git, taskId)
    if (task.record !== null) return
    const worker = Object.values(team.agents).find((a) => a.role === "worker" && a.taskId === taskId)
    const cooperative = worker?.capabilities.gateStrength === "cooperative"
    this.system(teamId, {
      _tag: "RecordTask",
      taskId,
      attempt: task.attempt,
      commit: commit(),
      changed: (script.changes[taskId] ?? []).map((c) => c.path),
      outside: task.attempt === 0 ? [...(script.outside[taskId] ?? [])] : [],
      unapproved: cooperative ? (script.unapproved[taskId] ?? { files: [], tools: [], commands: [] }) : null,
      ignoredHash: "simulated",
      ignoredComplete: true,
      markers:
        script.git.reworkLeavesMarkers === true && taskId === script.git.conflictTask && task.conflictBase !== null
          ? script.git.conflict.map((f) => f.path)
          : [],
    })
  }

  /**
   * M6's merge: the ready tasks in order onto the start commit. The script's conflict task
   * cannot be merged as first delivered; a rework or the user's resolution can.
   */
  private merge(teamId: string): void {
    const { team, script } = this.record(teamId)
    const git = team.git
    if (git === null || git.blocked !== null || git.merge.conflict !== null) return
    const wanted = wantedMerge(team, git)
    if (wanted.length === 0) return
    const entries: Array<{ taskId: string; commit: string; result: string }> = []
    for (const { taskId, commit: from } of wanted) {
      const task = taskGit(git, taskId)
      const clashes = taskId === script.git.conflictTask && task.attempt === 0 && task.resolution === null
      if (clashes && entries.length > 0) {
        this.system(teamId, {
          _tag: "RecordConflict",
          entries,
          at: entries.at(-1)!.result,
          taskId,
          files: script.git.conflict.map((f) => f.path),
        })
        return
      }
      const same = git.merge.entries[entries.length]
      const result = same?.taskId === taskId && same.commit === from ? same.result : commit()
      entries.push({ taskId, commit: from, result })
    }
    const paths = new Set(entries.flatMap((e) => (script.changes[e.taskId] ?? []).map((c) => c.path)))
    this.system(teamId, {
      _tag: "RecordMerge",
      entries,
      commit: entries.at(-1)!.result,
      newFiles: [
        ...(team.from === undefined ? [] : this.soloWork(team.from.team).newFiles),
        ...script.git.newFiles.filter((f) => paths.has(f)),
      ],
      newFilesComplete: true,
    })
  }

  private launch(teamId: string, agentId: string): void {
    const record = this.record(teamId)
    const agent = record.team.agents[agentId]
    if (agent?.process !== "requested" || record.team.status !== "active") return
    const launchId = `l${++record.launches}`
    const hooks = this.terminalAgents.get(`${teamId}/${agentId}`)
    this.system(teamId, {
      _tag: "BeginLaunch",
      agentId,
      launchId,
      tokenHash: "simulated",
      ...(hooks === undefined ? {} : { runtime: "terminal" as const, hooks }),
    })
    // A terminal's first turn is on its command line, so it is begun before the program starts.
    const turnId = `t${record.turns + 1}`
    if (hooks !== undefined) {
      record.turns++
      this.system(teamId, { _tag: "BeginTurn", agentId, launchId, turnId })
    }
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
        base: record.team.git?.base ?? "",
      })
    }
    if (hooks !== undefined) {
      this.system(teamId, { _tag: "TurnStarted", agentId, launchId, turnId, providerTurnId: turnId })
      return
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
    if (agent.role === "solo") return this.solo(teamId, agent.launchId!, false)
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
        if (message.kind === "conflict" && team.git?.merge.conflict?.by === null) {
          act({ _tag: "ProposeResolution", text: script.git.proposal })
        }
      } else if (agent.role === "reviewer") {
        if ((message.kind === "review-request" || message.kind === "continue") && team.review === null) {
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
          const rework = body.rework !== undefined
          if (!rework && taskId === script.approvalTask && agent.launchId !== null) {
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
          if (!rework && taskId === script.questionTask) act({ _tag: "AskLead", text: script.question })
          else submit()
        }
        if (message.kind === "answer" || message.kind === "continue") submit()
      }
    }
    this.endTurn(teamId, agentId)
  }

  /** One turn of a direct task's agent: it may ask first, then works and says what it did. */
  private solo(teamId: string, launchId: string, answered: boolean): void {
    const record = this.record(teamId)
    const turn = record.script.solo[record.soloTurns]
    const launch = { agentId: SOLO_AGENT, launchId }
    if (turn?.asks !== undefined && !answered) {
      const key = `k-solo-${record.soloTurns}`
      this.system(teamId, { _tag: "RequestApproval", ...launch, key, request: turn.asks })
      return
    }
    if (turn !== undefined) record.soloTurns++
    this.system(teamId, { _tag: "RecordSaid", ...launch, text: turn?.says ?? "好的，没有要改的文件。" })
    this.endTurn(teamId, SOLO_AGENT)
  }

  private answered(teamId: string, approvalId: string): void {
    const record = this.record(teamId)
    const approval = record.team.approvals.find((a) => a.id === approvalId)
    const agent = approval === undefined ? undefined : record.team.agents[approval.agentId]
    if (approval === undefined || agent === undefined || agent.launchId !== approval.launchId) return
    if (agent.process !== "running" || agent.turn === null) return
    if (agent.role === "solo") {
      const launch = { agentId: agent.id, launchId: approval.launchId }
      if (approval.state === "approved") this.system(teamId, { _tag: "RecordActionDone", ...launch, key: approval.key })
      if (approval.state === "denied") this.system(teamId, { _tag: "RecordDenial", ...launch })
      return this.solo(teamId, approval.launchId, true)
    }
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
      detail: unknown ? PROCESS_DETAIL.stillRunning : NO_PROCESSES,
    })
  }
}

// ---- the default script: the prototype's login rate limit -------------------------------

const lines = (list: ReadonlyArray<["add" | "del" | "ctx", string]>) => list.map(([kind, t]) => ({ kind, text: t }))

export const GOAL = "给登录接口加上速率限制：同一个账号或 IP 每分钟最多 5 次，超过时返回 429。"

const PLAN: Plan = {
  tasks: [
    {
      taskId: "backend",
      goal: "在登录接口加上速率限制",
      scope: ["src/auth"],
      doneWhen: "超过限制时返回 429 和 Retry-After",
      provider: "claude",
    },
    {
      taskId: "tests",
      goal: "为速率限制写测试",
      scope: ["test/auth"],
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
      {
        path: "src/auth/login.ts",
        lines: lines([
          ["ctx", "export async function login(input, request) {"],
          ["add", "  await limitLogin(input.account, request.ip)"],
          ["ctx", "  const user = await findUser(input.account)"],
        ]),
      },
      {
        path: "src/auth/rate-limit.ts",
        lines: lines([["add", "export async function limitLogin(account, ip) { … }"]]),
      },
    ],
    tests: [
      {
        path: "test/auth/rate-limit.test.ts",
        lines: lines([
          ["add", "it('returns 429 after 5 attempts', async () => { … })"],
          ["add", "it('resets after one minute', async () => { … })"],
        ]),
      },
    ],
  },
  outside: {},
  unapproved: {},
  git: {
    refused: null,
    warnings: [],
    conflictTask: null,
    conflict: [
      {
        path: "src/auth/login.ts",
        base: "export async function login(input, request) {\n  const user = await findUser(input.account)\n",
        ours: "export async function login(input, request) {\n  await limitLogin(input.account, request.ip)\n  const user = await findUser(input.account)\n",
        theirs:
          "export async function login(input, request) {\n  await rateLimit.check(input.account)\n  const user = await findUser(input.account)\n",
      },
    ],
    proposal: "保留 limitLogin(account, ip)，测试改为调用它。",
    newFiles: ["src/auth/rate-limit.ts", "test/auth/rate-limit.test.ts"],
    branches: ["main"],
    reviewChanged: [],
  },
  solo: [
    {
      says: "登录接口现在返回 401 时没有写日志。我在 src/auth/login.ts 里加了一行，并新建了 src/auth/log.ts。",
      changes: [
        {
          path: "src/auth/login.ts",
          lines: lines([
            ["ctx", "  if (user === null) {"],
            ["add", "    logFailure(input.account, request.ip)"],
            ["ctx", "    return unauthorized()"],
          ]),
        },
        {
          path: "src/auth/log.ts",
          lines: lines([
            ["add", "export const logFailure = (account, ip) => log.warn('login failed', { account, ip })"],
          ]),
        },
      ],
      newFiles: ["src/auth/log.ts"],
    },
    {
      says: "加了一个测试，跑了登录相关的测试，都通过了。",
      changes: [
        {
          path: "test/auth/login.test.ts",
          lines: lines([["add", "it('writes a log line when the password is wrong', async () => { … })"]]),
        },
      ],
      newFiles: [],
    },
  ],
  stopFinds: "nothing",
}
