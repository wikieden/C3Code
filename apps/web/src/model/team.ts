/**
 * What the interface shows, worked out from the team as the server sees it. Pure functions:
 * the same inputs give the same output, and none of them looks at a provider's name.
 */
import {
  type Agent,
  type Approval,
  type Capabilities,
  type Git,
  type NoticeId,
  type Plan,
  PROCESS_DETAIL,
  type Provider,
  type ProviderInfo,
  type Question,
  type Role,
  type Team,
  type Unapproved,
  type InTerminal,
  type TerminalGate,
} from "@c3code/contracts"
import type { Entry } from "../data/backend.ts"
import { PROVIDER_NAME, ROLE_NAME, type StatusKey } from "../text/zh.ts"
import { SOLO_AGENT, SOLO_TASK } from "@c3code/core/direct"
import { noResultState } from "@c3code/core/activity"
import { terminalState, type TerminalState } from "./activity.ts"

const own = <A>(record: Readonly<Record<string, A>>, key: string): A | undefined =>
  Object.hasOwn(record, key) ? record[key] : undefined

const hasEnded = (process: Agent["process"]) =>
  process === "stopped" || process === "interrupted" || process === "finished"

// ---- agent status (ui-design 4.2) ------------------------------------------------

export const agentStatus = (team: Team, agent: Agent, now: number): StatusKey => {
  const process = agent.process
  const conflictTask = team.git?.merge.conflict?.taskId ?? null
  const inConflict = agent.role === "worker" && agent.taskId !== null && agent.taskId === conflictTask
  if (process === "unknown") return "unknown"
  // M6: it did its work and was ended. Its task may still be in a conflict.
  if (process === "finished") return inConflict ? "conflict" : "delivered"
  if (process === "stopped") return "stopped"
  if (process === "interrupted") return "interrupted"
  if (team.status === "stopping") return "stopping"
  if (agent.paused === "failed" || team.faults.some((f) => f.agentId === agent.id)) return "failed"
  if (agent.paused === "interrupted") return "interrupted"
  const terminal = terminalState(agent, now, team.approvals)
  const waitsForUser =
    terminal?.needsUser === true ||
    team.approvals.some((a) => a.agentId === agent.id && a.state === "pending") ||
    team.questions.some((q) => q.agentId === agent.id && q.status === "user")
  if (waitsForUser) return "needs-you"
  if (inConflict && agent.turn === null) return "conflict"
  if (team.questions.some((q) => q.agentId === agent.id && q.status === "lead")) return "waiting-lead"
  const delivered =
    (agent.taskId !== null && own(team.results, agent.taskId) !== undefined) ||
    (agent.role === "reviewer" && team.review !== null)
  if (delivered && agent.turn === null) return "delivered"
  if (process === "requested" || process === "starting") return "queued"
  // The agent of a direct task waits for the user's next message once its turn has ended.
  if ((terminal?.state === "idle" || (agent.role === "solo" && terminal === null)) && agent.turn === null) return "idle"
  return "working"
}

/** Agents whose state may need the user first: unknown, then those waiting on the user. */
const statusRank: Partial<Record<StatusKey, number>> = { unknown: 0, "needs-you": 1, failed: 1, conflict: 1 }

export interface StripRow {
  readonly agent: Agent
  readonly status: StatusKey
  /** The agent's last real progress line, never a guess from the time (ui-design 4.3). */
  readonly detail: string | null
  readonly lastAt: string | null
  /** O4: for an agent in a terminal, what its program is doing and who said so. */
  readonly terminal: TerminalState | null
}

/** The team strip: every agent but the lead, those needing the user first. */
export const stripRows = (team: Team, entries: ReadonlyArray<Entry>, now: number): ReadonlyArray<StripRow> =>
  Object.values(team.agents)
    .filter((a) => a.role !== "lead")
    .map((agent) => ({
      agent,
      status: agentStatus(team, agent, now),
      terminal: terminalState(agent, now, team.approvals),
      // After the process ended, the team line says what the check found; only "unknown" keeps its detail.
      detail: agent.detail === "" || hasEnded(agent.process) ? null : agent.detail,
      lastAt: lastTouched(entries, agent.id),
    }))
    .toSorted((a, b) => (statusRank[a.status] ?? 9) - (statusRank[b.status] ?? 9))

const lastTouched = (entries: ReadonlyArray<Entry>, agentId: string): string | null => {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i]!
    if ("agentId" in entry.event && entry.event.agentId === agentId) return entry.at
  }
  return null
}

// ---- the items waiting for the user (one at a time) ---------------------------------

export type PendingItem =
  | { readonly kind: "unknown"; readonly id: string; readonly agent: Agent }
  | { readonly kind: "interrupted"; readonly id: string }
  | { readonly kind: "approval"; readonly id: string; readonly approval: Approval; readonly agent: Agent }
  | { readonly kind: "question"; readonly id: string; readonly question: Question; readonly agent: Agent }
  | { readonly kind: "failed"; readonly id: string; readonly agent: Agent }
  /** O4: a question its own CLI asks in its terminal. C3Code cannot answer it from here. */
  | { readonly kind: "in-terminal"; readonly id: string; readonly agent: Agent; readonly state: TerminalState }
  | { readonly kind: "unapproved"; readonly id: string; readonly agent: Agent; readonly count: number }
  /** Files outside the task's scope. With a repository the user accepts them before merging; without, it is a note. */
  | {
      readonly kind: "outside"
      readonly id: string
      readonly taskId: string
      readonly files: ReadonlyArray<string>
      readonly accept: boolean
    }
  /** M6: changes without a matching approval, found when the task was recorded. Merged only after the user confirms. */
  | { readonly kind: "unconfirmed"; readonly id: string; readonly taskId: string; readonly unapproved: Unapproved }
  | { readonly kind: "conflict"; readonly id: string; readonly conflict: NonNullable<Git["merge"]["conflict"]> }
  /** M6: a check before recording, merging, reviewing or saving failed. */
  | { readonly kind: "blocked"; readonly id: string; readonly blocked: NonNullable<Git["blocked"]> }
  /** R2, R3: a step C3Code carries out failed every time, or its result is unknown. */
  | { readonly kind: "effect"; readonly id: string; readonly effect: Team["effects"][number] }
  /**
   * M7: the user stopped this agent alone; the team goes on. M8: also an agent whose process
   * ended on its own before its work was done ("interrupted") while the team is active, and
   * one C3Code stopped because it had worked too long without a break ("limit").
   */
  | {
      readonly kind: "agent-stopped"
      readonly id: string
      readonly agent: Agent
      /** "refused": a direct task whose repository cannot be used; nothing was started. */
      readonly why: "user" | "limit" | "exited" | "refused"
    }
  /** O5: a worker in a terminal ended a turn again without a result, after one reminder. The lead was told too. */
  | { readonly kind: "no-result"; readonly id: string; readonly agent: Agent }

/** A conflict that came back unresolved is a new item, also on the same merged result. */
const conflictId = (c: { readonly taskId: string; readonly at: string; readonly unresolvedIn?: number | undefined }) =>
  `conflict:${c.taskId}:${c.at}${c.unresolvedIn === undefined ? "" : `:${c.unresolvedIn}`}`

/** The order things arrived in, from the event log. Unknown items sort last. */
const arrival = (entries: ReadonlyArray<Entry>) => {
  const seen = new Map<string, number>()
  for (const { seq, event } of entries) {
    if (event._tag === "ApprovalRequested") seen.set(`approval:${event.approvalId}`, seq)
    if (event._tag === "QuestionEscalated") seen.set(`question:${event.questionId}`, seq)
    if (event._tag === "TurnEnded" && event.outcome === "failed") seen.set(`failed:${event.agentId}`, seq)
    if (event._tag === "ActionUnapproved") seen.set(`unapproved:${event.agentId}`, seq)
    if (event._tag === "ScopeChecked") seen.set(`outside:${event.taskId}`, seq)
    if (event._tag === "TaskRecorded") {
      seen.set(`outside:${event.taskId}`, seq)
      seen.set(`unconfirmed:${event.taskId}`, seq)
    }
    if (event._tag === "ConflictFound") seen.set(conflictId(event), seq)
    if (event._tag === "GitBlocked") seen.set("blocked", seq)
    if (event._tag === "EffectHeld") seen.set(`effect:${event.effectId}`, seq)
    if (event._tag === "AgentStopRequested" || event._tag === "WorkLimitReached")
      seen.set(`stopped:${event.agentId}`, seq)
    if (event._tag === "AgentEnded" && event.outcome === "interrupted") seen.set(`exited:${event.agentId}`, seq)
    if (event._tag === "MessageQueued" && event.kind === "no-result") {
      const agentId = (event.body as { readonly agentId?: unknown } | null)?.agentId
      if (typeof agentId === "string") seen.set(`no-result:${agentId}`, seq)
    }
  }
  return (id: string) => seen.get(id) ?? Number.MAX_SAFE_INTEGER
}

/**
 * Everything waiting for the user, in the order it arrived; an agent whose process state
 * cannot be confirmed comes first (ui-design section 5).
 */
export const pendingItems = (
  team: Team,
  entries: ReadonlyArray<Entry>,
  now: number,
  dismissed: ReadonlySet<string> = new Set(),
): ReadonlyArray<PendingItem> => {
  const agent = (id: string) => own(team.agents, id)
  const first: Array<PendingItem> = []
  const rest: Array<PendingItem> = []
  for (const a of Object.values(team.agents)) {
    if (a.process === "unknown") first.push({ kind: "unknown", id: `unknown:${a.id}`, agent: a })
  }
  if (team.status === "interrupted" && first.length === 0) rest.push({ kind: "interrupted", id: "interrupted" })
  for (const approval of team.approvals) {
    const who = agent(approval.agentId)
    if (approval.state === "pending" && who !== undefined && team.status === "active") {
      rest.push({ kind: "approval", id: `approval:${approval.id}`, approval, agent: who })
    }
  }
  for (const question of team.questions) {
    const who = agent(question.agentId)
    if (question.status === "user" && who !== undefined && team.status === "active") {
      rest.push({ kind: "question", id: `question:${question.id}`, question, agent: who })
    }
  }
  for (const a of Object.values(team.agents)) {
    const state = terminalState(a, now, team.approvals)
    if (state?.needsUser === true && team.status === "active")
      rest.push({ kind: "in-terminal", id: `in-terminal:${a.id}:${state.at ?? ""}`, agent: a, state })
    if (a.paused === "failed" && a.process === "running" && team.status === "active") {
      rest.push({ kind: "failed", id: `failed:${a.id}`, agent: a })
    }
    const count = team.unapproved.filter((u) => u.agentId === a.id).length
    if (count > 0) rest.push({ kind: "unapproved", id: `unapproved:${a.id}`, agent: a, count })
  }
  for (const a of Object.values(team.agents)) {
    if (a.process === "stopped" && a.stopRequested && team.status === "active")
      rest.push({ kind: "agent-stopped", id: `stopped:${a.id}`, agent: a, why: a.workLimit == null ? "user" : "limit" })
    if (a.process === "interrupted" && team.status === "active")
      rest.push({
        kind: "agent-stopped",
        id: `exited:${a.id}`,
        agent: a,
        why: isDirect(team) && a.detail === PROCESS_DETAIL.repoRefused ? "refused" : "exited",
      })
    // Until it submits or starts another turn.
    const stalled =
      a.taskId !== null &&
      own(team.results, a.taskId) === undefined &&
      a.process === "running" &&
      a.turn === null &&
      team.status === "active" &&
      noResultState(team, a.id).leadTold
    if (stalled) rest.push({ kind: "no-result", id: `no-result:${a.id}`, agent: a })
  }
  const git = team.git
  if (git === null) {
    for (const [taskId, scope] of Object.entries(team.scopes)) {
      if (scope.outside.length > 0)
        rest.push({ kind: "outside", id: `outside:${taskId}`, taskId, files: scope.outside, accept: false })
    }
  } else {
    for (const [taskId, task] of Object.entries(git.tasks)) {
      const record = task.record
      if (record === null || record.attempt !== task.attempt) continue
      if (record.outside.length > 0 && !task.outsideAccepted)
        rest.push({ kind: "outside", id: `outside:${taskId}`, taskId, files: record.outside, accept: true })
      const u = record.unapproved
      if (u !== null && u.files.length + u.tools.length > 0 && !task.unapprovedConfirmed)
        rest.push({ kind: "unconfirmed", id: `unconfirmed:${taskId}`, taskId, unapproved: u })
    }
    const conflict = git.merge.conflict
    // While the worker resolves it (by "agent"), nothing waits for the user.
    if (conflict !== null && conflict.by !== "agent" && team.status === "active")
      rest.push({ kind: "conflict", id: conflictId(conflict), conflict })
    if (git.blocked !== null) rest.push({ kind: "blocked", id: "blocked", blocked: git.blocked })
  }
  for (const effect of team.effects) rest.push({ kind: "effect", id: `effect:${effect.id}`, effect })
  const order = arrival(entries)
  return [...first, ...rest.toSorted((a, b) => order(a.id) - order(b.id))].filter((i) => !dismissed.has(i.id))
}

// ---- capabilities and notices --------------------------------------------------------

/** Notices before the lead starts (on the new-task page). */
export const leadNotices = (lead: ProviderInfo | undefined, terminal = false): ReadonlyArray<NoticeLine> => {
  const lines: Array<NoticeLine> = [{ id: "cost", provider: null }]
  if (lead === undefined) return lines
  return [...lines, ...noticesOf(lead, terminal)]
}

export interface NoticeLine {
  readonly id: NoticeId | "no-resume" | "cost"
  readonly provider: Provider | null
  /** O6: for "terminal-workers", what C3Code holds back there. */
  readonly gate?: TerminalGate
}

/**
 * What C3Code holds back of an agent in a terminal: in the mode it was started in, which the
 * server may since have changed for new ones.
 */
export const gateOf = (
  agent: Pick<Agent, "provider" | "access">,
  providers: ReadonlyArray<ProviderInfo>,
): TerminalGate | null => {
  const gate = providers.find((p) => p.provider === agent.provider)?.terminalGate ?? null
  return gate === null || agent.access === undefined ? gate : { ...gate, access: agent.access }
}

/** O5-3: what running in a terminal means is told only for an agent the user chose to run in one. */
const noticesOf = (entry: ProviderInfo, terminal: boolean): ReadonlyArray<NoticeLine> => {
  const ids = new Set<NoticeLine["id"]>(entry.notices.filter((id) => terminal || id !== "terminal-workers"))
  // These two follow from the declared capabilities, so they show whatever else is declared.
  if (entry.capabilities.gateStrength === "cooperative") ids.add("cooperative-gate")
  if (!entry.capabilities.resumesSession) ids.add("no-resume")
  const gate = entry.terminalGate
  return [...ids].map((id) => ({
    id,
    provider: entry.provider,
    ...(id === "terminal-workers" && gate !== null ? { gate } : {}),
  }))
}

/** The plan with the agents the user chose for some tasks (M7 3.3), as the team would work to it. */
export const withChoices = (plan: Plan, chosen: Readonly<Record<string, Provider>>): Plan => ({
  ...plan,
  tasks: plan.tasks.map((t) => (Object.hasOwn(chosen, t.taskId) ? { ...t, provider: chosen[t.taskId]! } : t)),
})

/**
 * Notices for the agents a plan would start (above its confirm button). Every provider the
 * plan uses as a worker or reviewer, once, in plan order.
 */
export const planNotices = (
  plan: Plan,
  providers: ReadonlyArray<ProviderInfo>,
  inTerminal: InTerminal = { tasks: [], reviewer: false },
): ReadonlyArray<NoticeLine> => {
  const used = [
    ...new Set<Provider>([...plan.tasks.map((t) => t.provider), ...(plan.reviewer === null ? [] : [plan.reviewer])]),
  ]
  const terminal = new Set<Provider>([
    ...plan.tasks.filter((t) => inTerminal.tasks.includes(t.taskId)).map((t) => t.provider),
    ...(inTerminal.reviewer && plan.reviewer !== null ? [plan.reviewer] : []),
  ])
  return used.flatMap((p) => {
    const entry = providers.find((e) => e.provider === p)
    return entry === undefined ? [] : noticesOf(entry, terminal.has(p))
  })
}

/**
 * O5-3: the agents of a plan the user chose to run in a terminal, keeping only those whose
 * agent can run in one here: a task can change its agent after its terminal was chosen.
 */
export const terminalChoice = (
  plan: Plan,
  picked: { readonly tasks: ReadonlySet<string>; readonly reviewer: boolean },
  providers: ReadonlyArray<ProviderInfo>,
): InTerminal => {
  const can = (p: Provider) => providers.some((e) => e.provider === p && e.terminal)
  return {
    tasks: plan.tasks.filter((t) => picked.tasks.has(t.taskId) && can(t.provider)).map((t) => t.taskId),
    reviewer: picked.reviewer && plan.reviewer !== null && can(plan.reviewer),
  }
}

/** Whether "send now" can be offered to this agent. v0.1 queues everything. */
export const canSendNow = (capabilities: Capabilities) =>
  (capabilities.midTurnMessages as string) !== "unused" && (capabilities.midTurnMessages as string) !== "unsupported"

/** Providers that may take a role, with the reason the others may not. */
export const choices = (providers: ReadonlyArray<ProviderInfo>, role: Role) =>
  providers.map((entry) => ({
    entry,
    allowed: entry.available && entry.capabilities.roles.includes(role),
    why: !entry.available
      ? ("unavailable" as const)
      : entry.capabilities.roles.includes(role)
        ? null
        : ("role" as const),
  }))

// ---- the conversation ------------------------------------------------------------------

export type StreamItem =
  | { readonly kind: "goal"; readonly seq: number; readonly text: string }
  | {
      readonly kind: "user"
      readonly seq: number
      readonly text: string
      readonly delivery: string
      /** The agent it went to besides the lead (M7 SendToAgent), or null for the lead. */
      readonly to: string | null
    }
  | {
      readonly kind: "plan"
      readonly seq: number
      readonly version: number
      readonly plan: Plan
      readonly state: "pending" | "approved" | "rejected" | "old"
    }
  | {
      readonly kind: "decision"
      readonly seq: number
      readonly at: string | null
      readonly text: string
      readonly note: string | null
      readonly detail: string | null
    }
  | {
      readonly kind: "result"
      readonly seq: number
      readonly taskId: string
      readonly agentId: string | null
      readonly summary: string
    }
  /** What an agent said during its work (v0.1.2). */
  | { readonly kind: "said"; readonly seq: number; readonly agentId: string; readonly text: string }
  | { readonly kind: "review"; readonly seq: number; readonly verdict: string; readonly summary: string }
  | { readonly kind: "fault"; readonly seq: number; readonly agentId: string; readonly reason: string }
  /** Something the Git layer found (M6), as a line in the record. */
  | {
      readonly kind: "git"
      readonly seq: number
      readonly at: string | null
      readonly text: string
      readonly files: ReadonlyArray<string>
    }
  | { readonly kind: "team"; readonly seq: number; readonly status: "stopping" | "stopped" | "interrupted" | "active" }
  /** Checkpoint budget: a task's ignored files were not fingerprinted, so they are not compared. */
  /** C3Code stopped an agent after this long without a break. */
  | {
      readonly kind: "limit"
      readonly seq: number
      readonly at: string | null
      readonly agentId: string
      readonly limitMs: number
    }
  | {
      readonly kind: "checkpoint"
      readonly seq: number
      readonly at: string | null
      readonly taskId: string
      readonly stage: "record" | "recheck"
      readonly reason: "too-many" | "over-budget"
    }

/**
 * The conversation with the lead, built from the event log: the goal, plans, results,
 * review, and a one-line record of each decision the user made (Orca's approval record).
 */
export const streamItems = (team: Team, entries: ReadonlyArray<Entry>): ReadonlyArray<StreamItem> => {
  const items: Array<StreamItem> = []
  const approvals = new Map(team.approvals.map((a) => [a.id, a]))
  const questions = new Map(team.questions.map((q) => [q.id, q]))
  const plans = new Map<number, Plan>()
  for (const { seq, event, at } of entries) {
    switch (event._tag) {
      case "TeamCreated":
        items.push({ kind: "goal", seq, text: event.goal })
        break
      case "MessageQueued":
        // A message straight to an agent also goes to the lead, marked with `sentTo`: shown once, from that copy.
        if (event.kind === "user" && event.to === mainId(team)) {
          const now = team.messages.find((m) => m.id === event.messageId)
          // The current text, after any edit; a deleted message is no longer part of the conversation.
          const body = (now?.body ?? event.body) as { text?: unknown; sentTo?: unknown } | null
          const delivery = now?.delivery ?? event.delivery
          if (typeof body?.text === "string" && delivery !== "deleted") {
            const to = typeof body.sentTo === "string" ? body.sentTo : null
            items.push({ kind: "user", seq, text: body.text, delivery, to })
          }
        }
        break
      case "PlanProposed": {
        plans.set(event.version, event.plan)
        const state =
          team.pending?.version === event.version
            ? "pending"
            : team.approved?.version === event.version
              ? "approved"
              : "old"
        items.push({ kind: "plan", seq, version: event.version, plan: event.plan, state })
        break
      }
      case "PlanDecided": {
        const chosen = Object.entries(event.providers ?? {})
        items.push({
          kind: "decision",
          seq,
          at,
          text: `plan:${event.version}:${event.approved}`,
          note: event.note,
          detail:
            chosen.length === 0
              ? null
              : chosen
                  .map(([taskId, p]) => `${planTaskTitle(team, event.version, plans, taskId)} → ${PROVIDER_NAME[p]}`)
                  .join("；"),
        })
        break
      }
      case "ApprovalDecided": {
        const approval = approvals.get(event.approvalId)
        items.push({
          kind: "decision",
          seq,
          at,
          text: `approval:${event.approve}:${approval?.agentId ?? ""}`,
          note: event.note,
          detail: approval?.request.command ?? approval?.request.tool ?? null,
        })
        break
      }
      case "QuestionAnswered":
        if (event.by === "user") {
          items.push({
            kind: "decision",
            seq,
            at,
            text: `answer:${questions.get(event.questionId)?.agentId ?? ""}`,
            note: event.text,
            detail: null,
          })
        }
        break
      case "ResultSubmitted": {
        const owner = Object.values(team.agents).find((a) => a.taskId === event.taskId)
        items.push({ kind: "result", seq, taskId: event.taskId, agentId: owner?.id ?? null, summary: event.summary })
        break
      }
      case "ReviewSubmitted":
        items.push({ kind: "review", seq, verdict: event.verdict, summary: event.summary })
        break
      case "AgentSaid":
        items.push({ kind: "said", seq, agentId: event.agentId, text: event.text })
        break
      case "TeamFaulted":
        items.push({ kind: "fault", seq, agentId: event.agentId, reason: event.reason })
        break
      case "TeamStatusChanged":
        items.push({ kind: "team", seq, status: event.status })
        break
      case "AgentStopRequested":
        items.push({ kind: "decision", seq, at, text: `stop-agent:${event.agentId}`, note: null, detail: null })
        break
      case "WorkLimitReached":
        items.push({ kind: "limit", seq, at, agentId: event.agentId, limitMs: event.limitMs })
        break
      case "OutOfScopeAccepted":
        items.push({ kind: "decision", seq, at, text: `outside:${event.taskId}`, note: null, detail: null })
        break
      case "UnapprovedConfirmed":
        items.push({ kind: "decision", seq, at, text: `unapproved:${event.taskId}`, note: null, detail: null })
        break
      case "ReworkRequested":
        items.push({
          kind: "decision",
          seq,
          at,
          text: `rework:${event.by}:${event.taskId}`,
          note: event.note,
          detail: null,
        })
        break
      case "ConflictFound":
        items.push({
          kind: "git",
          seq,
          at,
          text: `${event.unresolvedIn === undefined ? "conflict" : "unresolved"}:${event.taskId}`,
          files: event.files,
        })
        break
      case "CheckpointSkipped":
        items.push({ kind: "checkpoint", seq, at, taskId: event.taskId, stage: event.stage, reason: event.reason })
        break
      case "ResolutionChosen":
        items.push({ kind: "decision", seq, at, text: `resolve:${event.by}`, note: null, detail: null })
        break
      case "ResolutionSubmitted":
        items.push({ kind: "decision", seq, at, text: "resolved", note: null, detail: null })
        break
      case "GitUnblocked":
        items.push({ kind: "decision", seq, at, text: `retry:${event.rerecord}`, note: null, detail: null })
        break
      case "SaveRequested":
        items.push({ kind: "decision", seq, at, text: "save", note: null, detail: event.branch })
        break
      case "AgentContinued":
        items.push({
          kind: "decision",
          seq,
          at,
          text: `continue:${event.agentId}`,
          note: null,
          detail: null,
        })
        break
    }
  }
  // A plan the user asked to change shows as such.
  return items.map((item) =>
    item.kind === "plan" &&
    item.state === "old" &&
    items.some((d) => d.kind === "decision" && d.text === `plan:${item.version}:false`)
      ? { ...item, state: "rejected" as const }
      : item,
  )
}

const planTaskTitle = (team: Team, version: number, plans: ReadonlyMap<number, Plan>, taskId: string) =>
  plans.get(version)?.tasks.find((t) => t.taskId === taskId)?.goal ?? taskTitle(team, taskId)

// ---- the merged changes (M6 GetChanges) ----------------------------------------------

export interface DiffLine {
  readonly kind: "add" | "del" | "ctx" | "hunk"
  readonly text: string
}

const HEADER =
  /^(?:index |--- |\+\+\+ |new file mode|deleted file mode|old mode|new mode|similarity index|rename from|rename to|copy from|copy to)/

/** A `git diff` as files of lines, for the monospace view (no diff library, M7 plan decision 2). */
export const diffFiles = (
  diff: string,
): ReadonlyArray<{ readonly path: string; readonly lines: ReadonlyArray<DiffLine> }> => {
  const files: Array<{ path: string; lines: Array<DiffLine> }> = []
  for (const line of diff.split("\n")) {
    const start = /^diff --git a\/.* b\/(.*)$/.exec(line)
    if (start !== null) {
      files.push({ path: start[1]!, lines: [] })
      continue
    }
    const file = files.at(-1)
    if (file === undefined || (file.lines.length === 0 && HEADER.test(line))) continue
    if (line.startsWith("@@")) file.lines.push({ kind: "hunk", text: line })
    else if (line.startsWith("+")) file.lines.push({ kind: "add", text: line.slice(1) })
    else if (line.startsWith("-")) file.lines.push({ kind: "del", text: line.slice(1) })
    else if (line.startsWith(" ")) file.lines.push({ kind: "ctx", text: line.slice(1) })
    else if (line !== "") file.lines.push({ kind: "ctx", text: line })
  }
  return files
}

/**
 * The merged changes are drawn in parts (M7 report 4, the user's choice B): drawing 5,000
 * lines at once blocked the page for 1.4–1.9 s. A part is whole files, at least one, adding
 * files while the part stays within PART_LINES lines. Returns where the part after `from` ends.
 */
export const PART_LINES = 500

export const diffPartEnd = (
  files: ReadonlyArray<{ readonly lines: ReadonlyArray<unknown> }>,
  from: number,
  budget: number = PART_LINES,
): number => {
  let end = from
  let lines = 0
  while (end < files.length && (end === from || lines + files[end]!.lines.length <= budget)) {
    lines += files[end]!.lines.length
    end++
  }
  return end
}

/** v0.1.2: the user works with one agent, with no lead, plan or review. */
export const isDirect = (team: Team): boolean => team.mode === "direct"

/** The agent the message box talks to: the lead, or a direct task's only agent. */
const mainId = (team: Team) => (isDirect(team) ? SOLO_AGENT : "lead")
export const mainOf = (team: Team): Agent | undefined => own(team.agents, mainId(team))

/** What a direct task changed since it started, as of its last snapshot. */
export const directChanges = (team: Team): ReadonlyArray<string> =>
  own(team.git?.tasks ?? {}, SOLO_TASK)?.record?.changed ?? []

/** Whether every change of a direct task is in the last save. */
export const allSaved = (team: Team): boolean =>
  team.git?.saved !== undefined && team.git.saved.from === team.git.merge.commit

interface AskedTurn {
  readonly ids: ReadonlyArray<string>
  readonly at: string | null
}

/** What the user asked for in the last turn that changed files, for a commit message; or null. */
export const lastChangeRequest = (
  team: Team,
  entries: ReadonlyArray<Pick<Entry, "event" | "at">>,
): { readonly text: string; readonly at: string | null } | null => {
  let commit: string | null = null
  let turn: AskedTurn | null = null
  let last: AskedTurn | null = null
  for (const { event, at } of entries) {
    if (event._tag === "BaseRecorded") commit = event.commit
    if (event._tag === "TurnSending" && event.agentId === SOLO_AGENT) turn = { ids: event.messageIds, at }
    if (event._tag === "MergeRecorded" && event.commit !== commit) {
      commit = event.commit
      if (turn !== null) last = turn
    }
  }
  if (last === null) return null
  const said = team.messages.flatMap((m) => {
    if (!last.ids.includes(m.id)) return []
    const body = m.body as { readonly goal?: unknown; readonly text?: unknown }
    const words = m.kind === "goal" ? body.goal : m.kind === "user" ? body.text : null
    return typeof words === "string" && words.trim() !== "" ? [words.trim()] : []
  })
  return said.length === 0 ? null : { text: said.join("\n\n"), at: last.at }
}

const SUBJECT_MAX = 72
/** As the server takes it (CommitMessage). */
const MESSAGE_MAX = 4000

/** A commit message from what the user asked for: a short first line, then all of it if that cut some off. */
export const commitMessage = (asked: string): string => {
  const text = asked
    .replace(/\r\n?/g, "\n")
    // oxlint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "")
    .trim()
  const [first = "", ...rest] = text.split("\n")
  const more = rest.join("\n").trim()
  const whole =
    first.length > SUBJECT_MAX
      ? `${first.slice(0, SUBJECT_MAX - 1)}…\n\n${text}`
      : more === ""
        ? first
        : `${first.trimEnd()}\n\n${more}`
  return whole.slice(0, MESSAGE_MAX)
}

const WORDS_MAX = 40
const two = (n: number) => String(n).padStart(2, "0")

/**
 * A new branch's name: the day, then the plain words of what was asked (branch names here hold
 * no Chinese), or a changed file's name if it has none. `taken` are names C3Code saved to.
 */
export const branchName = (
  asked: string,
  changed: ReadonlyArray<string>,
  day: Date,
  taken: ReadonlyArray<string>,
): string => {
  const words: Array<string> = []
  // Paths and commands say little in a name; the plain words around them do.
  for (const part of asked.split(/[^A-Za-z0-9_./-]+/)) {
    if (!/^[A-Za-z][A-Za-z0-9_-]+$/.test(part)) continue
    const word = part.toLowerCase().replace(/[_-]+$/, "")
    if (words.includes(word) || word.length > WORDS_MAX) continue
    if ([...words, word].join("-").length > WORDS_MAX || words.length === 4) break
    words.push(word)
  }
  if (words.length === 0) {
    const file = (changed[0]?.split("/").at(-1) ?? "").replace(/\.[^.]*$/, "")
    words.push(
      file
        .replace(/[^A-Za-z0-9_-]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, WORDS_MAX) || "changes",
    )
  }
  const name = `c3code/${two(day.getMonth() + 1)}${two(day.getDate())}-${words.join("-")}`
  let free = name
  for (let n = 2; taken.includes(free); n++) free = `${name}-${n}`
  return free
}

/** Messages to that agent that the user wrote and that have not gone out. */
export const queuedForMain = (team: Team) =>
  team.messages.filter(
    (m) => m.to === mainId(team) && m.kind === "user" && m.delivery !== "delivered" && m.delivery !== "deleted",
  )

/** Whether the user may still change or take back this message: theirs, and not started to be sent (M7 3.3). */
export const editable = (message: Team["messages"][number]) =>
  message.kind === "user" && (message.delivery === "queued" || message.delivery === "unsent")

/** The agent a copy to the lead was sent to (M7 SendToAgent), or null. */
export const sentTo = (message: Team["messages"][number]): string | null => {
  const to = (message.body as { sentTo?: unknown } | null)?.sentTo
  return typeof to === "string" ? to : null
}

/** True when nothing should continue, merge or save: some process state is unconfirmed. */
export const blocked = (team: Team) => Object.values(team.agents).some((a) => a.process === "unknown")

/** The display name for an agent: its task for workers, its role otherwise. */
export const agentTitle = (team: Team, agent: Agent): string => {
  if (agent.role === "worker" && agent.taskId !== null) {
    const task = team.approved?.plan.tasks.find((t) => t.taskId === agent.taskId)
    return task?.goal ?? agent.taskId
  }
  return ROLE_NAME[agent.role]
}

/** "title（provider）", as the interface names an agent everywhere. */
export const agentName = (team: Team, agent: Agent): string =>
  // The only agent of a direct task needs no other name.
  agent.role === "solo"
    ? PROVIDER_NAME[agent.provider]
    : `${agentTitle(team, agent)}（${PROVIDER_NAME[agent.provider]}）`

export const taskTitle = (team: Team, taskId: string): string =>
  (team.approved ?? team.pending)?.plan.tasks.find((t) => t.taskId === taskId)?.goal ??
  (isDirect(team) ? team.goal : taskId)
