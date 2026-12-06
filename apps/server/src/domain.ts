/**
 * Collaboration rules as pure functions: `decide` turns a command into events and the
 * side effects they ask for (outbox intents), and `evolve` applies events. No I/O, clocks
 * or random values. The store calls `decide` inside its transaction, so every check here
 * holds at commit time, and the events and intents are saved together.
 *
 * The rules never look at a provider's name. What differs between agents comes from the
 * capabilities its adapter declared, saved on the agent when it was requested.
 */
import {
  type Actor,
  type Agent,
  type AgentCommand,
  type Capabilities,
  type Command,
  type Event,
  type FaultReason,
  type Intent,
  type Message,
  type Plan,
  type Provider,
  ROLE_COMMANDS,
  SUPPORTED_MCP,
  type TaskContract,
  type Team,
  toolsForRole,
} from "@c3code/contracts"

export type { Agent, Approval, Message, ProcessStatus, Question, Team } from "@c3code/contracts"
import type { Approval, Question } from "@c3code/contracts"
export { ROLE_COMMANDS, SUPPORTED_MCP, TOOL_COMMANDS, toolsForRole } from "@c3code/contracts"

/** What `decide` needs from outside: the capabilities each provider's adapter declares. */
export interface DecideContext {
  readonly capabilities: (provider: Provider) => Capabilities
}

/** Agents besides the lead, including the reviewer. This is not a spending cap. */
export const MAX_AGENTS = 3

type ProcessStatus = Agent["process"]

export const emptyTeam: Team = {
  exists: false,
  goal: "",
  status: "active",
  planVersion: 0,
  pending: null,
  approved: null,
  agents: {},
  questions: [],
  results: {},
  review: null,
  messages: [],
  faults: [],
  approvals: [],
  unapproved: [],
  worktrees: {},
  scopes: {},
}

/** Looks up saved entries only. `record["constructor"]` would find a built-in instead. */
export const own = <A>(record: Readonly<Record<string, A>>, key: string): A | undefined =>
  Object.hasOwn(record, key) ? record[key] : undefined

// ---- evolve ----------------------------------------------------------------

const patchAgent = (team: Team, id: string, patch: Partial<Agent>): Team => {
  const agent = own(team.agents, id)
  if (agent === undefined) throw new Error(`event refers to unknown agent ${id}`)
  return { ...team, agents: { ...team.agents, [id]: { ...agent, ...patch } } }
}

const patchQuestion = (team: Team, id: string, patch: Partial<Question>): Team => ({
  ...team,
  questions: team.questions.map((q) => (q.id === id ? { ...q, ...patch } : q)),
})

const patchMessages = (team: Team, ids: ReadonlyArray<string>, patch: Partial<Message>): Team => ({
  ...team,
  messages: team.messages.map((m) => (ids.includes(m.id) ? { ...m, ...patch } : m)),
})

const patchApproval = (team: Team, id: string, patch: Partial<Approval>): Team => ({
  ...team,
  approvals: team.approvals.map((a) => (a.id === id ? { ...a, ...patch } : a)),
})

export const evolve = (team: Team, event: Event): Team => {
  switch (event._tag) {
    case "TeamCreated":
      return { ...team, exists: true, goal: event.goal }
    case "AgentRequested":
      return {
        ...team,
        agents: {
          ...team.agents,
          [event.agentId]: {
            id: event.agentId,
            role: event.role,
            provider: event.provider,
            taskId: event.taskId,
            process: "requested",
            launchId: null,
            pid: null,
            startTime: null,
            ready: false,
            sessionId: null,
            mcpVersion: null,
            turn: null,
            paused: null,
            detail: "",
            capabilities: event.capabilities,
          },
        },
      }
    case "AgentRelaunchRequested":
      return patchAgent(team, event.agentId, {
        // A new session for a provider that does not resume, so its new id is expected.
        ...(own(team.agents, event.agentId)?.capabilities.resumesSession === true ? {} : { sessionId: null }),
        process: "requested",
        launchId: null,
        pid: null,
        startTime: null,
        ready: false,
        mcpVersion: null,
        turn: null,
        paused: null,
        detail: "",
      })
    case "LaunchStarting":
      return patchAgent(team, event.agentId, { process: "starting", launchId: event.launchId })
    case "LaunchRunning":
      return patchAgent(team, event.agentId, { process: "running", pid: event.pid, startTime: event.startTime })
    case "AgentEnded":
      return patchAgent(team, event.agentId, { process: event.outcome, turn: null, detail: event.detail })
    case "PlanProposed":
      return { ...team, planVersion: event.version, pending: { version: event.version, plan: event.plan } }
    case "PlanDecided":
      return { ...team, pending: null, approved: event.approved ? team.pending : team.approved }
    case "QuestionAsked":
      return {
        ...team,
        questions: [
          ...team.questions,
          {
            id: event.questionId,
            agentId: event.agentId,
            text: event.text,
            status: "lead",
            escalation: null,
            answer: null,
          },
        ],
      }
    case "QuestionEscalated":
      return patchQuestion(team, event.questionId, { status: "user", escalation: event.text })
    case "QuestionAnswered":
      return patchQuestion(team, event.questionId, {
        status: "answered",
        answer: { by: event.by, text: event.text },
      })
    case "ResultSubmitted":
      return { ...team, results: { ...team.results, [event.taskId]: event.summary } }
    case "ReviewSubmitted":
      return { ...team, review: { verdict: event.verdict, summary: event.summary } }
    case "MessageQueued":
      return {
        ...team,
        messages: [
          ...team.messages,
          {
            id: event.messageId,
            to: event.to,
            kind: event.kind,
            body: event.body,
            delivery: event.delivery,
            turnId: null,
          },
        ],
      }
    case "MessageRequeued":
      return patchMessages(team, [event.messageId], { delivery: "queued", turnId: null })
    case "MessagesHeld":
      return patchMessages(team, event.messageIds, { delivery: event.delivery })
    case "TurnSending":
      return patchMessages(
        patchAgent(team, event.agentId, { turn: { id: event.turnId, phase: "sending", providerTurnId: null } }),
        event.messageIds,
        { delivery: "sending", turnId: event.turnId },
      )
    case "TurnStarted":
      return {
        ...patchAgent(team, event.agentId, {
          turn: { id: event.turnId, phase: "active", providerTurnId: event.providerTurnId },
        }),
        messages: team.messages.map((m) => (m.turnId === event.turnId ? { ...m, delivery: "delivered" as const } : m)),
      }
    case "TurnEnded":
      return patchAgent(team, event.agentId, {
        turn: null,
        paused: event.outcome === "completed" ? null : event.outcome,
      })
    case "LaunchReady":
      return patchAgent(team, event.agentId, {
        ready: true,
        sessionId: event.sessionId,
        mcpVersion: event.mcpVersion,
      })
    case "AgentContinued":
      return patchAgent(team, event.agentId, { paused: null })
    case "ApprovalDenied":
      return team
    case "ApprovalRequested":
      return {
        ...team,
        approvals: [
          ...team.approvals,
          {
            id: event.approvalId,
            agentId: event.agentId,
            launchId: event.launchId,
            key: event.key,
            turnId: event.turnId,
            request: event.request,
            state: "pending",
            note: null,
          },
        ],
      }
    case "ApprovalDecided":
      return patchApproval(team, event.approvalId, {
        state: event.approve ? "approved" : "denied",
        note: event.note,
      })
    case "ApprovalSettled":
      return patchApproval(team, event.approvalId, { state: event.state })
    case "ActionUnapproved":
      return {
        ...team,
        unapproved: [
          ...team.unapproved,
          { agentId: event.agentId, launchId: event.launchId, tool: event.tool, detail: event.detail },
        ],
      }
    case "WorktreeCreated":
      return {
        ...team,
        worktrees: { ...team.worktrees, [event.agentId]: { path: event.path, branch: event.branch, base: event.base } },
      }
    case "ScopeChecked":
      return { ...team, scopes: { ...team.scopes, [event.taskId]: { changed: event.changed, outside: event.outside } } }
    case "TeamFaulted":
      return { ...team, faults: [...team.faults, { agentId: event.agentId, reason: event.reason }] }
    case "TeamStatusChanged":
      return { ...team, status: event.status }
  }
}

// ---- decide ----------------------------------------------------------------

export type Decision =
  | {
      readonly _tag: "Accepted"
      readonly events: ReadonlyArray<Event>
      readonly intents: ReadonlyArray<Intent>
      readonly result: unknown
    }
  | { readonly _tag: "Rejected"; readonly reason: string }

const reject = (reason: string): Decision => ({ _tag: "Rejected", reason })
/** Intents are added by `decide` itself, from the state before and after these events. */
const accept = (events: ReadonlyArray<Event>, result: unknown = { ok: true }): Decision => ({
  _tag: "Accepted",
  events,
  intents: [],
  result,
})

export const hasEnded = (process: ProcessStatus) => process === "stopped" || process === "interrupted"
const mayBeAlive = (process: ProcessStatus) => process === "starting" || process === "running" || process === "unknown"

/** The current launch of a running agent in an active team. Nothing else may act. */
export const isCurrentAgent = (team: Team, agentId: string, launchId: string): boolean => {
  const agent = own(team.agents, agentId)
  return team.status === "active" && agent?.process === "running" && agent.launchId === launchId
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/** Collects events and applies each one, so later steps see earlier changes. */
class Draft {
  readonly events: Array<Event> = []
  team: Team
  constructor(team: Team) {
    this.team = team
  }
  add(event: Event) {
    this.events.push(event)
    this.team = evolve(this.team, event)
    return this
  }
  message(to: string, kind: Message["kind"], body: unknown) {
    const process = own(this.team.agents, to)?.process
    const held = process === undefined || hasEnded(process) || process === "unknown"
    return this.add({
      _tag: "MessageQueued",
      messageId: `m${this.team.messages.length + 1}`,
      to,
      kind,
      body,
      delivery: held ? "unsent" : "queued",
    })
  }
  /** Ends a launch. Waiting messages are kept but never sent automatically. */
  end(agent: Agent, outcome: "stopped" | "interrupted" | "unknown", detail: string) {
    const mine = this.team.messages.filter((m) => m.to === agent.id)
    const queued = mine.filter((m) => m.delivery === "queued").map((m) => m.id)
    const sending = mine.filter((m) => m.delivery === "sending").map((m) => m.id)
    if (queued.length > 0) this.add({ _tag: "MessagesHeld", messageIds: queued, delivery: "unsent" })
    // It may or may not have arrived, so it must not be sent again automatically.
    if (sending.length > 0) this.add({ _tag: "MessagesHeld", messageIds: sending, delivery: "unknown" })
    // A request nobody answered can no longer be answered. An approved action that was not
    // seen to finish may or may not have run, so it must be asked for again (M3 plan 3.5).
    for (const a of this.team.approvals) {
      if (a.agentId !== agent.id || a.launchId !== agent.launchId) continue
      if (a.state === "pending") this.add({ _tag: "ApprovalSettled", approvalId: a.id, state: "voided" })
      if (a.state === "approved") this.add({ _tag: "ApprovalSettled", approvalId: a.id, state: "uncertain" })
    }
    this.add({ _tag: "AgentEnded", agentId: agent.id, launchId: agent.launchId, outcome, detail })
    return this.settleStop()
  }
  /** Starts stopping the whole team. Agents that were never started have nothing to check. */
  stop() {
    this.add({ _tag: "TeamStatusChanged", status: "stopping" })
    for (const agent of Object.values(this.team.agents)) {
      if (agent.process === "requested") this.end(agent, "stopped", "never started")
    }
    return this.settleStop()
  }
  /** "Stopped" appears only when no running processes were found for any agent. This cannot prove that all exited. */
  settleStop() {
    if (this.team.status === "stopping" && Object.values(this.team.agents).every((a) => hasEnded(a.process))) {
      this.add({ _tag: "TeamStatusChanged", status: "stopped" })
    }
    return this
  }
}

const planProblem = (team: Team, plan: Plan, context: DecideContext): string | null => {
  const ids = plan.tasks.map((t) => t.taskId)
  if (new Set(ids).size !== ids.length) return "task ids must be unique"
  for (const t of plan.tasks) {
    if (!context.capabilities(t.provider).roles.includes("worker")) return `${t.provider} cannot be a worker`
  }
  if (plan.reviewer !== null && !context.capabilities(plan.reviewer).roles.includes("reviewer")) {
    return `${plan.reviewer} cannot be the reviewer`
  }
  const started = Object.values(team.agents)
  const taskAgents = new Set([...ids, ...started.flatMap((a) => (a.taskId === null ? [] : [a.taskId]))])
  const reviewer = plan.reviewer !== null || team.agents.reviewer !== undefined
  if (taskAgents.size + (reviewer ? 1 : 0) > MAX_AGENTS) {
    return `at most ${MAX_AGENTS} agents besides the lead, including the reviewer`
  }
  for (const agent of started) {
    if (agent.taskId === null) continue
    const before = team.approved?.plan.tasks.find((t) => t.taskId === agent.taskId)
    const after = plan.tasks.find((t) => t.taskId === agent.taskId)
    if (!same(before, after)) return `task ${agent.taskId} has already started and cannot be changed or removed`
  }
  if (team.agents.reviewer !== undefined && plan.reviewer !== team.agents.reviewer.provider) {
    return "the reviewer has already started and cannot be changed"
  }
  return null
}

const decideAgent = (team: Team, agent: Agent, command: AgentCommand, context: DecideContext): Decision => {
  const draft = new Draft(team)
  switch (command._tag) {
    case "ProposePlan": {
      const current = team.pending ?? team.approved
      if (current !== null && same(current.plan, command.plan)) {
        return accept([], { version: current.version })
      }
      const problem = planProblem(team, command.plan, context)
      if (problem !== null) return reject(problem)
      const version = team.planVersion + 1
      return accept(draft.add({ _tag: "PlanProposed", version, plan: command.plan }).events, { version })
    }
    case "AssignTask": {
      const task = team.approved?.plan.tasks.find((t) => t.taskId === command.taskId)
      if (task === undefined) return reject("the user has not approved a plan with this task")
      const agentId = `w-${task.taskId}`
      // One agent per task, even when the request id is different.
      if (own(team.agents, agentId) !== undefined) return accept([], { agentId })
      if (Object.values(team.agents).filter((a) => a.role !== "lead").length >= MAX_AGENTS) {
        return reject(`at most ${MAX_AGENTS} agents besides the lead`)
      }
      draft.add({
        _tag: "AgentRequested",
        agentId,
        role: "worker",
        provider: task.provider,
        taskId: task.taskId,
        capabilities: context.capabilities(task.provider),
      })
      return accept(draft.message(agentId, "task", task).events, { agentId })
    }
    case "AnswerQuestion":
    case "AskUser": {
      const question = team.questions.find((q) => q.id === command.questionId)
      if (question === undefined) return reject("no such question")
      if (command._tag === "AskUser") {
        if (question.status === "user" && question.escalation === command.text) return accept([])
        if (question.status !== "lead") return reject("this question is not waiting for the lead")
        draft.add({ _tag: "QuestionEscalated", questionId: question.id, text: command.text })
        return accept(draft.events)
      }
      if (question.answer?.by === "lead" && question.answer.text === command.text) return accept([])
      if (question.status !== "lead") return reject("this question is not waiting for the lead")
      draft.add({ _tag: "QuestionAnswered", questionId: question.id, by: "lead", text: command.text })
      draft.message(question.agentId, "answer", { questionId: question.id, by: "lead", text: command.text })
      return accept(draft.events)
    }
    case "StartReview": {
      if (team.agents.reviewer !== undefined) return accept([], { agentId: "reviewer" })
      const approved = team.approved?.plan
      if (approved === undefined || approved.reviewer === null) return reject("the approved plan has no reviewer")
      if (team.pending !== null) return reject("a changed plan is waiting for the user")
      if (approved.tasks.some((t) => own(team.results, t.taskId) === undefined)) {
        return reject("some tasks have no result yet")
      }
      draft.add({
        _tag: "AgentRequested",
        agentId: "reviewer",
        role: "reviewer",
        provider: approved.reviewer,
        taskId: null,
        capabilities: context.capabilities(approved.reviewer),
      })
      draft.message("reviewer", "review-request", { goal: team.goal, results: team.results })
      return accept(draft.events, { agentId: "reviewer" })
    }
    case "AskLead": {
      const open = team.questions.find((q) => q.agentId === agent.id && q.status !== "answered")
      if (open !== undefined) {
        return open.text === command.text
          ? accept([], { questionId: open.id })
          : reject("you already have an open question")
      }
      if (agent.taskId !== null && own(team.results, agent.taskId) !== undefined) {
        return reject("this task already has a result")
      }
      const questionId = `q${team.questions.length + 1}`
      draft.add({ _tag: "QuestionAsked", questionId, agentId: agent.id, text: command.text })
      draft.message("lead", "question", { questionId, taskId: agent.taskId, text: command.text })
      return accept(draft.events, { questionId })
    }
    case "SubmitResult": {
      // The task comes from the agent's identity, so it cannot submit another agent's task.
      const taskId = agent.taskId
      if (taskId === null) return reject("this agent has no task")
      const existing = own(team.results, taskId)
      if (existing !== undefined) {
        return existing === command.summary ? accept([]) : reject("this task already has a result")
      }
      if (team.questions.some((q) => q.agentId === agent.id && q.status !== "answered")) {
        return reject("your question has not been answered")
      }
      draft.add({ _tag: "ResultSubmitted", taskId, summary: command.summary })
      return accept(draft.message("lead", "result", { taskId, summary: command.summary }).events)
    }
    case "SubmitReview": {
      const review = { verdict: command.verdict, summary: command.summary }
      if (team.review !== null) return same(team.review, review) ? accept([]) : reject("already reviewed")
      draft.add({ _tag: "ReviewSubmitted", ...review })
      return accept(draft.message("lead", "review", review).events)
    }
  }
}

const unfinished = (team: Team, agent: Agent): boolean =>
  agent.role === "lead" ||
  (agent.role === "worker" && agent.taskId !== null && own(team.results, agent.taskId) === undefined) ||
  (agent.role === "reviewer" && team.review === null)

/** Told to an agent whose approved actions may or may not have run before a stop. */
export const UNCERTAIN_NOTE =
  "These actions were approved before the stop, but C3Code did not see them finish, so they may or may not have run. Check before doing them again. Doing one again needs a new approval."

/** What an agent in a new session is told first (plan 4.4). The state follows it. */
export const NEW_SESSION_NOTE =
  "C3Code was stopped or restarted, and the user chose to continue. This is a new session, so your earlier conversation is not available. The rest of this message is the team's state so far. Carry on from there, and do not redo what is already done."

/**
 * The team's state for an agent that continues. `relaunch` is true when it starts again
 * after a stop or restart; for a provider that does not resume, that is a new session,
 * so it also gets what its earlier session would have known.
 */
const continueBody = (team: Team, agent: Agent, relaunch: boolean): unknown => {
  const fresh = relaunch && !agent.capabilities.resumesSession
  const intro = fresh ? { session: "new", note: NEW_SESSION_NOTE } : {}
  if (agent.role === "lead") {
    return {
      ...intro,
      goal: team.goal,
      plan: team.approved?.plan ?? null,
      waitingForUser: team.pending?.version ?? null,
      assigned: Object.values(team.agents).flatMap((a) => (a.taskId === null ? [] : [a.taskId])),
      questions: team.questions.filter((q) => q.status !== "answered"),
      results: team.results,
      review: team.review,
      ...(fresh
        ? {
            pendingPlan: team.pending,
            answeredQuestions: team.questions.filter((q) => q.status === "answered"),
            reviewStarted: Object.values(team.agents).some((a) => a.role === "reviewer"),
          }
        : {}),
    }
  }
  if (agent.role === "reviewer") {
    return { ...intro, goal: team.goal, results: team.results, ...(fresh ? { plan: team.approved?.plan ?? null } : {}) }
  }
  const contract: TaskContract | undefined = team.approved?.plan.tasks.find((t) => t.taskId === agent.taskId)
  // Approved before the stop, but not seen to finish: the agent must ask again (M3 plan 3.5).
  const uncertain = team.approvals.filter((a) => a.agentId === agent.id && a.state === "uncertain")
  return {
    ...intro,
    contract,
    questions: team.questions.filter((q) => q.agentId === agent.id),
    ...(uncertain.length > 0
      ? {
          uncertainActions: uncertain.map((a) => a.request),
          uncertainNote: UNCERTAIN_NOTE,
        }
      : {}),
  }
}

const decideUser = (team: Team, command: Exclude<Command, AgentCommand>, context: DecideContext): Decision => {
  const draft = new Draft(team)
  if (command._tag === "CreateTeam") {
    if (team.exists) return reject("this team already exists")
    const capabilities = context.capabilities(command.lead)
    if (!capabilities.roles.includes("lead")) return reject(`${command.lead} cannot be the lead`)
    draft.add({ _tag: "TeamCreated", goal: command.goal, lead: command.lead })
    draft.add({
      _tag: "AgentRequested",
      agentId: "lead",
      role: "lead",
      provider: command.lead,
      taskId: null,
      capabilities,
    })
    return accept(draft.message("lead", "goal", { goal: command.goal }).events)
  }
  if (!team.exists) return reject("no such team")
  switch (command._tag) {
    case "DecidePlan": {
      if (team.status !== "active") return reject("the team is not active")
      if (team.pending === null || team.pending.version !== command.version) {
        return reject("this is not the plan version waiting for approval")
      }
      draft.add({
        _tag: "PlanDecided",
        version: command.version,
        approved: command.approve,
        note: command.note,
      })
      draft.message("lead", command.approve ? "plan-approved" : "plan-rejected", {
        version: command.version,
        note: command.note,
      })
      return accept(draft.events)
    }
    case "AnswerUserQuestion": {
      if (team.status !== "active") return reject("the team is not active")
      const question = team.questions.find((q) => q.id === command.questionId)
      if (question?.status !== "user") return reject("this question is not waiting for the user")
      const body = { questionId: question.id, by: "user", text: command.text }
      draft.add({ _tag: "QuestionAnswered", questionId: question.id, by: "user", text: command.text })
      draft.message(question.agentId, "answer", body)
      return accept(draft.message("lead", "answer", body).events)
    }
    case "SendToLead":
      if (team.status !== "active") return reject("the team is not active")
      return accept(draft.message("lead", "user", { text: command.text }).events)
    case "ResendMessage": {
      const message = team.messages.find((m) => m.id === command.messageId)
      if (message === undefined || (message.delivery !== "unsent" && message.delivery !== "unknown")) {
        return reject("only a message marked unsent or unknown can be sent again")
      }
      if (team.status !== "active" || own(team.agents, message.to)?.process !== "running") {
        return reject("the recipient is not running")
      }
      return accept(draft.add({ _tag: "MessageRequeued", messageId: message.id }).events)
    }
    case "ContinueAgent": {
      const agent = own(team.agents, command.agentId)
      if (team.status !== "active" || agent?.process !== "running" || agent.paused === null) {
        return reject("this agent is not waiting for you to continue it")
      }
      draft.add({ _tag: "AgentContinued", agentId: agent.id })
      return accept(draft.message(agent.id, "continue", continueBody(team, agent, false)).events)
    }
    case "DecideApproval": {
      if (team.status !== "active") return reject("the team is not active")
      const approval = team.approvals.find((a) => a.id === command.approvalId)
      if (approval === undefined) return reject("no such request")
      if (approval.state !== "pending") return reject("this request is not waiting for an answer")
      // The launch that asked must still be the one running.
      if (!isCurrentAgent(team, approval.agentId, approval.launchId)) {
        return reject("the agent that asked is no longer running")
      }
      const agent = own(team.agents, approval.agentId)!
      draft.add({ _tag: "ApprovalDecided", approvalId: approval.id, approve: command.approve, note: command.note })
      if (!command.approve && command.note !== null && !agent.capabilities.denyNoteInReply) {
        draft.message(agent.id, "approval-denied", {
          approvalId: approval.id,
          request: approval.request,
          note: command.note,
        })
      }
      return accept(draft.events, { approvalId: approval.id, approve: command.approve })
    }
    case "StopTeam": {
      if (team.status === "stopping" || team.status === "stopped") return accept([])
      return accept(draft.stop().events)
    }
    case "ResumeTeam": {
      if (team.status === "stopping") return reject("the team is still stopping")
      const agents = Object.values(team.agents)
      if (agents.some((a) => a.process === "unknown" || a.process === "starting")) {
        return reject("some processes are not confirmed to have exited")
      }
      const relaunch = agents.filter((a) => hasEnded(a.process) && unfinished(team, a))
      if (relaunch.length === 0) return reject("there is nothing to continue")
      if (team.status !== "active") draft.add({ _tag: "TeamStatusChanged", status: "active" })
      for (const agent of relaunch) {
        draft.add({ _tag: "AgentRelaunchRequested", agentId: agent.id })
        draft.message(agent.id, "continue", continueBody(team, agent, true))
      }
      return accept(draft.events)
    }
    default:
      return reject("the user cannot send this command")
  }
}

const decideSystem = (team: Team, command: Exclude<Command, AgentCommand>): Decision => {
  const draft = new Draft(team)
  if (command._tag === "Recover") {
    if (!team.exists || team.status === "stopped" || team.status === "interrupted") return accept([])
    if (team.status === "active") draft.add({ _tag: "TeamStatusChanged", status: "interrupted" })
    for (const agent of Object.values(team.agents)) {
      if (agent.process === "requested") {
        draft.end(agent, "interrupted", "the server restarted before this agent was started")
      } else if (agent.process === "starting" || agent.process === "running") {
        draft.end(agent, "unknown", "the server restarted; this agent's processes have not been checked")
      }
    }
    return accept(draft.events)
  }
  if (command._tag === "RecordScope") {
    if (own(team.results, command.taskId) === undefined) return reject("this task has no result")
    if (own(team.scopes, command.taskId) !== undefined) return accept([])
    const { taskId, changed, outside } = command
    return accept(draft.add({ _tag: "ScopeChecked", taskId, changed, outside }).events)
  }
  // Only the user may continue an agent.
  if (!("agentId" in command) || command._tag === "ContinueAgent") return reject("not a system command")
  const agent = own(team.agents, command.agentId)
  if (agent === undefined) return reject("no such agent")
  if (command._tag === "RecordWorktree") {
    const existing = own(team.worktrees, agent.id)
    const { path, branch, base } = command
    if (existing !== undefined)
      return same(existing, { path, branch, base }) ? accept([]) : reject("a different worktree")
    return accept(draft.add({ _tag: "WorktreeCreated", agentId: agent.id, path, branch, base }).events)
  }
  if (command._tag === "BeginLaunch") {
    if (team.status !== "active" || agent.process !== "requested") return reject("this agent is not waiting to start")
    draft.add({
      _tag: "LaunchStarting",
      agentId: agent.id,
      launchId: command.launchId,
      tokenHash: command.tokenHash,
    })
    return accept(draft.events)
  }
  if (agent.launchId !== command.launchId) return reject("this is an earlier launch")
  switch (command._tag) {
    case "RecordProcess":
      if (agent.process !== "starting") return reject("this agent is not starting")
      draft.add({
        _tag: "LaunchRunning",
        agentId: agent.id,
        launchId: command.launchId,
        pid: command.pid,
        startTime: command.startTime,
      })
      return accept(draft.events)
    case "RecordReady": {
      if (!isCurrentAgent(team, agent.id, command.launchId)) return reject("this agent is not active")
      if (agent.ready) return reject("this agent is already ready")
      const launch = { agentId: agent.id, launchId: command.launchId }
      const fault = (reason: FaultReason) => accept(draft.add({ _tag: "TeamFaulted", ...launch, reason }).stop().events)
      // The agent's own report is not enough. The server must have seen this launch connect.
      if (command.mcpVersion === null || !SUPPORTED_MCP.includes(command.mcpVersion)) {
        return fault("mcp-not-connected")
      }
      if (!same(command.tools.toSorted(), toolsForRole(agent.role))) return fault("wrong-tools")
      if (agent.sessionId !== null && agent.sessionId !== command.sessionId) return fault("wrong-session")
      const { sessionId, mcpVersion } = command
      return accept(draft.add({ _tag: "LaunchReady", ...launch, sessionId, mcpVersion }).events)
    }
    case "RecordDenial":
      return accept(draft.add({ _tag: "ApprovalDenied", agentId: agent.id, launchId: command.launchId }).events)
    case "RequestApproval": {
      if (!isCurrentAgent(team, agent.id, command.launchId)) return reject("this agent is not active")
      const launch = { agentId: agent.id, launchId: command.launchId }
      const repeat = team.approvals.find((a) => a.launchId === command.launchId && a.key === command.key)
      if (repeat !== undefined) return accept([], { approvalId: repeat.id })
      // Outside a turn C3Code started, nothing may be asked for.
      if (agent.turn === null) return reject("C3Code has not started a turn for this agent")
      const approvalId = `a${team.approvals.length + 1}`
      draft.add({
        _tag: "ApprovalRequested",
        ...launch,
        approvalId,
        key: command.key,
        turnId: agent.turn.id,
        request: command.request,
      })
      return accept(draft.events, { approvalId })
    }
    case "RecordActionDone": {
      const approval = team.approvals.find((a) => a.launchId === command.launchId && a.key === command.key)
      if (approval?.state === "done") return accept([])
      if (approval?.state !== "approved") return reject("this action was not approved")
      return accept(draft.add({ _tag: "ApprovalSettled", approvalId: approval.id, state: "done" }).events)
    }
    case "RecordUnapproved": {
      if (!isCurrentAgent(team, agent.id, command.launchId)) return reject("this agent is not active")
      const { tool, detail } = command
      return accept(
        draft.add({ _tag: "ActionUnapproved", agentId: agent.id, launchId: command.launchId, tool, detail }).events,
      )
    }
    case "RecordFault":
      if (team.status !== "active") return reject("the team is already stopping")
      if (command.reason === "not-ready-in-time" && agent.ready) return reject("this agent became ready in time")
      draft.add({
        _tag: "TeamFaulted",
        agentId: agent.id,
        launchId: command.launchId,
        reason: command.reason,
      })
      return accept(draft.stop().events)
    case "BeginTurn": {
      if (!isCurrentAgent(team, agent.id, command.launchId)) return reject("this agent is not active")
      if (!agent.ready) return reject("this agent's tools have not been checked")
      if (agent.paused !== null) return reject("this agent is waiting for the user")
      if (agent.turn !== null) return reject("this agent is still working")
      const queued = team.messages.filter((m) => m.to === agent.id && m.delivery === "queued")
      if (queued.length === 0) return reject("there is nothing to send")
      draft.add({
        _tag: "TurnSending",
        agentId: agent.id,
        launchId: command.launchId,
        turnId: command.turnId,
        messageIds: queued.map((m) => m.id),
      })
      return accept(
        draft.events,
        queued.map((m) => ({ id: m.id, kind: m.kind, body: m.body })),
      )
    }
    case "TurnStarted": {
      if (agent.turn?.id !== command.turnId) return reject("this is not the current turn")
      const { turnId, providerTurnId } = command
      if (agent.turn.providerTurnId !== null) {
        return agent.turn.providerTurnId === providerTurnId
          ? accept([])
          : reject("the current turn has a different provider id")
      }
      const launch = { agentId: agent.id, launchId: command.launchId }
      return accept(draft.add({ _tag: "TurnStarted", ...launch, turnId, providerTurnId }).events)
    }
    case "TurnEnded": {
      if (agent.turn?.id !== command.turnId) return reject("this is not the current turn")
      const { turnId, providerTurnId, outcome } = command
      const launch = { agentId: agent.id, launchId: command.launchId }
      if (agent.turn.providerTurnId !== null && agent.turn.providerTurnId !== providerTurnId) {
        return reject("the current turn has a different provider id")
      }
      if (agent.turn.providerTurnId === null) {
        if (providerTurnId !== null) {
          // Ending a turn proves that it started, even if the start message was lost.
          draft.add({ _tag: "TurnStarted", ...launch, turnId, providerTurnId })
        } else {
          // The provider refused this turn, so its messages never reached the agent.
          const ids = team.messages.filter((m) => m.turnId === turnId).map((m) => m.id)
          draft.add({ _tag: "MessagesHeld", messageIds: ids, delivery: "unsent" })
        }
      }
      return accept(draft.add({ _tag: "TurnEnded", ...launch, turnId, outcome }).events)
    }
    case "RecordEnd":
      if (!mayBeAlive(agent.process)) return accept([])
      if (!command.confirmed) {
        if (agent.process === "unknown" && agent.detail === command.detail) return accept([])
        return accept(draft.end(agent, "unknown", command.detail).events)
      }
      return accept(draft.end(agent, team.status === "stopping" ? "stopped" : "interrupted", command.detail).events)
    default:
      return reject("not a system command")
  }
}

const AGENT_COMMANDS: ReadonlySet<string> = new Set(Object.values(ROLE_COMMANDS).flat())
const isAgentCommand = (command: Command): command is AgentCommand => AGENT_COMMANDS.has(command._tag)

const decideCommand = (team: Team, actor: Actor, command: Command, context: DecideContext): Decision => {
  if (actor._tag === "Agent") {
    const agent = own(team.agents, actor.agentId)
    if (agent === undefined || !isCurrentAgent(team, actor.agentId, actor.launchId)) {
      return reject("this agent session is no longer active")
    }
    if (!isAgentCommand(command) || !ROLE_COMMANDS[agent.role].includes(command._tag)) {
      return reject("this role cannot do that")
    }
    // Between turns, and in a turn C3Code did not start, an agent cannot act.
    if (agent.turn === null) return reject("C3Code has not started a turn for this agent")
    return decideAgent(team, agent, command, context)
  }
  if (isAgentCommand(command)) return reject("only an agent can send this command")
  return actor._tag === "User" ? decideUser(team, command, context) : decideSystem(team, command)
}

// ---- intents ---------------------------------------------------------------

/**
 * The side effects a state asks for, each with a key. `decide` emits an intent when its key
 * appears: something that was not wanted before this command is wanted after it. A wanted
 * effect that is already waiting is not asked for twice, and the executor checks the state
 * again before acting, so an intent whose moment has passed does nothing.
 */
const wanted = (team: Team): ReadonlyArray<readonly [string, Intent]> => {
  const out: Array<readonly [string, Intent]> = []
  // Decisions first, as the prototype did, so an answer is written before anything else.
  for (const a of team.approvals) {
    if (a.state === "approved" || a.state === "denied")
      out.push([`answer:${a.id}`, { _tag: "AnswerApproval", approvalId: a.id }])
  }
  for (const agent of Object.values(team.agents)) {
    const { taskId } = agent
    if (
      taskId !== null &&
      own(team.worktrees, agent.id) !== undefined &&
      own(team.results, taskId) !== undefined &&
      own(team.scopes, taskId) === undefined &&
      agent.turn === null
    ) {
      out.push([`scope:${taskId}`, { _tag: "CheckScope", taskId }])
    }
  }
  for (const agent of Object.values(team.agents)) {
    if (team.status === "stopping") {
      // Includes "unknown", because the user asked to stop everything.
      if (!hasEnded(agent.process) && agent.process !== "requested" && agent.launchId !== null) {
        const { launchId, pid } = agent
        out.push([`stop:${agent.id}:${launchId}:${pid}`, { _tag: "StopLaunch", agentId: agent.id, launchId, pid }])
      }
    } else if (team.status === "active") {
      if (agent.process === "requested") out.push([`start:${agent.id}`, { _tag: "StartLaunch", agentId: agent.id }])
      else if (
        agent.process === "running" &&
        agent.launchId !== null &&
        agent.ready &&
        agent.paused === null &&
        agent.turn === null &&
        team.messages.some((m) => m.to === agent.id && m.delivery === "queued")
      ) {
        out.push([
          `send:${agent.id}:${agent.launchId}`,
          { _tag: "SendTurn", agentId: agent.id, launchId: agent.launchId },
        ])
      }
    }
  }
  return out
}

/** The intents whose keys are wanted after the events and were not wanted before them. */
export const intentsFor = (before: Team, after: Team): ReadonlyArray<Intent> => {
  const already = new Set(wanted(before).map(([key]) => key))
  return wanted(after).flatMap(([key, intent]) => (already.has(key) ? [] : [intent]))
}

export const decide = (team: Team, actor: Actor, command: Command, context: DecideContext): Decision => {
  const decision = decideCommand(team, actor, command, context)
  if (decision._tag === "Rejected" || decision.events.length === 0) return decision
  return { ...decision, intents: intentsFor(team, decision.events.reduce(evolve, team)) }
}
