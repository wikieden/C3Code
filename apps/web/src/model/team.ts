/**
 * What the interface shows, worked out from the team as the server sees it. Pure functions:
 * the same inputs give the same output, and none of them looks at a provider's name.
 */
import type { Agent, Approval, Capabilities, Plan, Provider, Question, Team } from "@c3code/contracts"
import type { Entry } from "../data/backend.ts"
import type { GitView } from "../data/gitShapes.ts"
import type { NoticeId, ProviderEntry } from "../data/notices.ts"
import { PROVIDER_NAME, ROLE_NAME, type StatusKey } from "../text/zh.ts"

const own = <A>(record: Readonly<Record<string, A>>, key: string): A | undefined =>
  Object.hasOwn(record, key) ? record[key] : undefined

// ---- agent status (ui-design 4.2) ------------------------------------------------

export const agentStatus = (team: Team, agent: Agent, git: GitView | null = null): StatusKey => {
  const process = agent.process
  if (process === "unknown") return "unknown"
  if (process === "stopped") return "stopped"
  if (process === "interrupted") return "interrupted"
  if (team.status === "stopping") return "stopping"
  if (agent.paused === "failed" || team.faults.some((f) => f.agentId === agent.id)) return "failed"
  if (agent.paused === "interrupted") return "interrupted"
  const waitsForUser =
    team.approvals.some((a) => a.agentId === agent.id && a.state === "pending") ||
    team.questions.some((q) => q.agentId === agent.id && q.status === "user")
  if (waitsForUser) return "needs-you"
  if (agent.taskId !== null && git?.conflict?.sides.some((s) => s.taskId === agent.taskId) === true) return "conflict"
  if (team.questions.some((q) => q.agentId === agent.id && q.status === "lead")) return "waiting-lead"
  const delivered =
    (agent.taskId !== null && own(team.results, agent.taskId) !== undefined) ||
    (agent.role === "reviewer" && team.review !== null)
  if (delivered && agent.turn === null) return "delivered"
  if (process === "requested" || process === "starting") return "queued"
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
}

/** The team strip: every agent but the lead, those needing the user first. */
export const stripRows = (team: Team, entries: ReadonlyArray<Entry>, git: GitView | null): ReadonlyArray<StripRow> =>
  Object.values(team.agents)
    .filter((a) => a.role !== "lead")
    .map((agent) => ({
      agent,
      status: agentStatus(team, agent, git),
      detail: agent.detail === "" ? null : agent.detail,
      lastAt: lastTouched(entries, agent.id),
    }))
    .toSorted((a, b) => (statusRank[a.status] ?? 9) - (statusRank[b.status] ?? 9))

const lastTouched = (entries: ReadonlyArray<Entry>, agentId: string): string | null => {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i]!
    if ("agentId" in entry.event && entry.event.agentId === agentId) return entry.at ?? null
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
  | { readonly kind: "unapproved"; readonly id: string; readonly agent: Agent; readonly count: number }
  | { readonly kind: "outside"; readonly id: string; readonly taskId: string; readonly files: ReadonlyArray<string> }
  | { readonly kind: "conflict"; readonly id: string; readonly path: string }

/** The order things arrived in, from the event log. Unknown items sort last. */
const arrival = (entries: ReadonlyArray<Entry>) => {
  const seen = new Map<string, number>()
  for (const { seq, event } of entries) {
    if (event._tag === "ApprovalRequested") seen.set(`approval:${event.approvalId}`, seq)
    if (event._tag === "QuestionEscalated") seen.set(`question:${event.questionId}`, seq)
    if (event._tag === "TurnEnded" && event.outcome === "failed") seen.set(`failed:${event.agentId}`, seq)
    if (event._tag === "ActionUnapproved") seen.set(`unapproved:${event.agentId}`, seq)
    if (event._tag === "ScopeChecked") seen.set(`outside:${event.taskId}`, seq)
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
  git: GitView | null,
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
    if (a.paused === "failed" && a.process === "running" && team.status === "active") {
      rest.push({ kind: "failed", id: `failed:${a.id}`, agent: a })
    }
    const count = team.unapproved.filter((u) => u.agentId === a.id).length
    if (count > 0) rest.push({ kind: "unapproved", id: `unapproved:${a.id}`, agent: a, count })
  }
  for (const [taskId, scope] of Object.entries(team.scopes)) {
    if (scope.outside.length > 0) rest.push({ kind: "outside", id: `outside:${taskId}`, taskId, files: scope.outside })
  }
  if (git?.conflict != null)
    rest.push({ kind: "conflict", id: `conflict:${git.conflict.path}`, path: git.conflict.path })
  const order = arrival(entries)
  return [...first, ...rest.toSorted((a, b) => order(a.id) - order(b.id))].filter((i) => !dismissed.has(i.id))
}

// ---- capabilities and notices --------------------------------------------------------

/** Notices before the lead starts (on the new-task page). */
export const leadNotices = (lead: ProviderEntry | undefined): ReadonlyArray<NoticeLine> => {
  const lines: Array<NoticeLine> = [{ id: "cost", provider: null }]
  if (lead === undefined) return lines
  return [...lines, ...noticesOf(lead)]
}

export type NoticeLine = { readonly id: NoticeId | "no-resume" | "cost"; readonly provider: Provider | null }

const noticesOf = (entry: ProviderEntry): ReadonlyArray<NoticeLine> => {
  const ids = new Set<NoticeLine["id"]>(entry.notices ?? [])
  // These two follow from the declared capabilities, so they show even before the server
  // declares notices (M7 plan 3.4).
  if (entry.capabilities.gateStrength === "cooperative") ids.add("cooperative-gate")
  if (!entry.capabilities.resumesSession) ids.add("no-resume")
  return [...ids].map((id) => ({ id, provider: entry.provider }))
}

/**
 * Notices for the agents a plan would start (above its confirm button). Every provider the
 * plan uses as a worker or reviewer, once, in plan order.
 */
export const planNotices = (plan: Plan, providers: ReadonlyArray<ProviderEntry>): ReadonlyArray<NoticeLine> => {
  const used = [
    ...new Set<Provider>([...plan.tasks.map((t) => t.provider), ...(plan.reviewer === null ? [] : [plan.reviewer])]),
  ]
  return used.flatMap((p) => {
    const entry = providers.find((e) => e.provider === p)
    return entry === undefined ? [] : noticesOf(entry)
  })
}

/** Whether "send now" can be offered to this agent. v0.1 queues everything. */
export const canSendNow = (capabilities: Capabilities) =>
  (capabilities.midTurnMessages as string) !== "unused" && (capabilities.midTurnMessages as string) !== "unsupported"

/** Providers that may take a role, with the reason the others may not. */
export const choices = (providers: ReadonlyArray<ProviderEntry>, role: "lead" | "worker" | "reviewer") =>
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
  | { readonly kind: "user"; readonly seq: number; readonly text: string; readonly delivery: string }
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
  | { readonly kind: "review"; readonly seq: number; readonly verdict: string; readonly summary: string }
  | { readonly kind: "fault"; readonly seq: number; readonly agentId: string; readonly reason: string }
  | { readonly kind: "team"; readonly seq: number; readonly status: "stopping" | "stopped" | "interrupted" | "active" }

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
        if (event.kind === "user" && event.to === "lead") {
          const text = (event.body as { text?: unknown } | null)?.text
          const now = team.messages.find((m) => m.id === event.messageId)
          if (typeof text === "string")
            items.push({ kind: "user", seq, text, delivery: now?.delivery ?? event.delivery })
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
      case "PlanDecided":
        items.push({
          kind: "decision",
          seq,
          at: at ?? null,
          text: `plan:${event.version}:${event.approved}`,
          note: event.note,
          detail: null,
        })
        break
      case "ApprovalDecided": {
        const approval = approvals.get(event.approvalId)
        items.push({
          kind: "decision",
          seq,
          at: at ?? null,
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
            at: at ?? null,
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
      case "TeamFaulted":
        items.push({ kind: "fault", seq, agentId: event.agentId, reason: event.reason })
        break
      case "TeamStatusChanged":
        items.push({ kind: "team", seq, status: event.status })
        break
      case "AgentContinued":
        items.push({
          kind: "decision",
          seq,
          at: at ?? null,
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

/** The lead's own state, for the top bar. */
export const leadOf = (team: Team): Agent | undefined => own(team.agents, "lead")

/** Messages to the lead that the user wrote and that have not gone out. */
export const queuedForLead = (team: Team) =>
  team.messages.filter((m) => m.to === "lead" && m.kind === "user" && m.delivery !== "delivered")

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
  `${agentTitle(team, agent)}（${PROVIDER_NAME[agent.provider]}）`

export const taskTitle = (team: Team, taskId: string): string =>
  (team.approved ?? team.pending)?.plan.tasks.find((t) => t.taskId === taskId)?.goal ?? taskId
