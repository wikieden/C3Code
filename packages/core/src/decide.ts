/**
 * Turns a command into events and the outbox intents they ask for. No I/O, clocks or
 * random values.
 */
import {
  type Actor,
  PROCESS_DETAIL,
  type Agent,
  type AgentCommand,
  type Command,
  type Event,
  type FaultReason,
  type Intent,
  type Message,
  isRecordOnly,
  type Plan,
  ROLE_COMMANDS,
  SCOPE_DESCRIPTION,
  SUPPORTED_MCP,
  type TaskContract,
  type Team,
  toolsForRole,
} from "@c3code/contracts"
import { mayType, noResultState, observeHook } from "./activity.ts"
import { afterAnswer, settledAsks } from "./asks.ts"
import {
  directInspection,
  earlierWork,
  notStartable,
  directUnsavable,
  snapshotDue,
  SOLO_AGAIN_NOTE,
  SOLO_AGENT,
  SOLO_SESSION_NOTE,
  SOLO_TASK,
} from "./direct.ts"
import { evolve } from "./evolve.ts"
import {
  allMerged,
  conflictFilesOf,
  markersLeft,
  MAX_REWORKS,
  outsideScope,
  planTasks,
  reviewCurrent,
  scopeEntryProblem,
  taskGit,
  workerOf,
} from "./git.ts"
import { intentsFor } from "./intents.ts"
import { type DecideContext, hasEnded, isCurrentAgent, lateReason, MAX_AGENTS, own } from "./team.ts"
import { workState } from "./workLimit.ts"

type ProcessStatus = Agent["process"]

export type Decision =
  | {
      readonly _tag: "Accepted"
      readonly events: ReadonlyArray<Event>
      readonly intents: ReadonlyArray<Intent>
      readonly result: unknown
    }
  /** `late`: the write named a launch or turn that is no longer current (R1). The store records it. */
  | { readonly _tag: "Rejected"; readonly reason: string; readonly late?: true }

const reject = (reason: string): Decision => ({ _tag: "Rejected", reason })

/** R2, R3: while a step waits for the user, its result does not count, so nothing may build on it as done. */
const EFFECT_WAITING = "a step C3Code carries out failed or has an unknown result; decide about it first"

/** Intents are added by `decide` itself, from the state before and after these events. */
const accept = (events: ReadonlyArray<Event>, result: unknown = { ok: true }): Decision => ({
  _tag: "Accepted",
  events,
  intents: [],
  result,
})

const mayBeAlive = (process: ProcessStatus) => process === "starting" || process === "running" || process === "unknown"

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/**
 * Told to the worker with a conflict rework. The task's goal can say something else than the
 * resolution the user chose, and in a real run (2026-12-22) the worker then changed no file.
 */
const CONFLICT_INSTRUCTIONS =
  "The files in conflictFiles now hold this task's work merged with the other tasks' work, with conflict markers (<<<<<<<, =======, >>>>>>>). Edit each of them now: make the conflicting lines as note says, and remove every marker line. The user chose what note says, so where goal or doneWhen says something else, note wins. Change nothing else. Then submit your result. C3Code does not take it while markers are left."
/**
 * Told to the worker with any other rework. In the next real run the note said to remove a file
 * that the goal still asked for, and the worker submitted again without changing anything. The
 * user's note wins over the goal; the lead's does not, because the user approved the goal.
 */
const REWORK_INSTRUCTIONS = {
  user: "You delivered this task before, and your folder still holds that work. The user sent it back: note says what to change. Make that change in the files now, even if goal or doneWhen says something else: note wins. Then submit your result.",
  lead: "You delivered this task before, and your folder still holds that work. The lead sent it back: note says what to change. Make that change in the files now. If note goes against goal or doneWhen, which the user approved, ask the lead first. Then submit your result.",
}
/**
 * What the user decided after approving the goal: each task they sent back, and each question
 * they answered, oldest first. In a passing real run (2026-12-22) the user had a file removed
 * that the goal asked for; the reviewer was not told and reported the file as missing, and the
 * worker's next rework asked about it again.
 */
type UserDecision = { readonly taskId: string | null } & (
  | { readonly sentBack: string | undefined }
  | { readonly question: string; readonly answer: string }
)
const userDecisions = (team: Team, taskId?: string): ReadonlyArray<UserDecision> =>
  // The lead is told each of them, in order.
  team.messages
    .filter((m) => m.to === "lead" && (m.kind === "rework" || m.kind === "answer"))
    .flatMap((m): ReadonlyArray<UserDecision> => {
      const body = m.body as { readonly taskId?: string; readonly note?: string; readonly questionId?: string }
      if (m.kind === "rework") return [{ taskId: body.taskId ?? null, sentBack: body.note }]
      const question = team.questions.find((q) => q.id === body.questionId)
      if (question?.answer?.by !== "user") return []
      const asked = own(team.agents, question.agentId)?.taskId ?? null
      return [{ taskId: asked, question: question.escalation ?? question.text, answer: question.answer.text }]
    })
    .filter((d) => taskId === undefined || d.taskId === taskId)

const DECISIONS_NOTE =
  "The user decided these after approving the goal, oldest first. They still hold, even where the goal or a task's doneWhen says something else; a later one wins over an earlier one."
/** Told with an earlier decision to a worker whose task is sent back again. */
const REWORK_DECISIONS_NOTE = {
  user: `${DECISIONS_NOTE} rework.note is the user's newest decision, so it wins over all of them. Do not ask again about what they settle.`,
  lead: `${DECISIONS_NOTE} If rework.note goes against one of them, ask the lead first. Do not ask again about what they settle.`,
}
const REVIEW_DECISIONS_NOTE = `${DECISIONS_NOTE} Review the work against the goal as they changed it: work that follows them is not an issue.`

/** `decisions` and what they mean, or nothing when the user has decided nothing yet. */
const withDecisions = (decisions: ReadonlyArray<UserDecision>, decisionsNote: string) =>
  decisions.length === 0 ? {} : { decisions, decisionsNote }

const reviewRequest = (team: Team) => ({
  goal: team.goal,
  results: team.results,
  ...withDecisions(userDecisions(team), REVIEW_DECISIONS_NOTE),
})

/** O8: told to the lead when a conflict rework comes back with conflict markers. */
export const UNRESOLVED_NOTE =
  "The worker delivered this task with conflict markers still in these files, so it was not merged. Propose a resolution again, with the exact result each conflicting line must have. The user decides."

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
      unread: true,
    })
  }
  /** Ends a launch. Waiting messages are kept but never sent automatically. */
  end(agent: Agent, outcome: "stopped" | "interrupted" | "unknown" | "finished", detail: string) {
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
      if (agent.process === "requested") this.end(agent, "stopped", PROCESS_DETAIL.neverStarted)
    }
    return this.settleStop()
  }
  /**
   * O8: a worker delivered its conflict rework with markers still in the files. The task is not
   * merged, so the conflict is open again: the lead is told, and the user decides as before.
   * One at a time, so another waits until the current one is settled and merged.
   */
  reopenConflict() {
    const git = this.team.git
    if (git === null || git.merge.conflict !== null || git.merge.commit === null) return this
    const taskId = planTasks(this.team).find((id) => markersLeft(taskGit(git, id)).length > 0)
    if (taskId === undefined) return this
    const task = taskGit(git, taskId)
    const files = markersLeft(task)
    const { entries, commit: at } = git.merge
    this.add({ _tag: "ConflictFound", entries, at, taskId, files, unresolvedIn: task.attempt })
    return this.message("lead", "conflict", {
      taskId,
      files,
      unresolved: true,
      reworksLeft: MAX_REWORKS - git.reworks,
      note: UNRESOLVED_NOTE,
    })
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
    // A task approved before this check (v0.1.0) stays as it is: a started one cannot be changed.
    const approved = team.approved?.plan.tasks.find((a) => a.taskId === t.taskId)
    if (same(approved, t)) continue
    for (const entry of t.scope) {
      const problem = scopeEntryProblem(entry)
      if (problem === null) continue
      const shown = entry.length > 80 ? `${entry.slice(0, 80)}...` : entry
      return `task ${t.taskId}: the scope entry ${JSON.stringify(shown)} cannot be used: ${problem}. ${SCOPE_DESCRIPTION} Correct the plan and propose it again now.`
    }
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
        ...(team.approved?.inTerminal?.tasks.includes(task.taskId) === true ? { runtime: "terminal" as const } : {}),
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
      if (team.effects.length > 0) return reject(EFFECT_WAITING)
      draft.add({
        _tag: "AgentRequested",
        agentId: "reviewer",
        role: "reviewer",
        provider: approved.reviewer,
        taskId: null,
        capabilities: context.capabilities(approved.reviewer),
        ...(team.approved?.inTerminal?.reviewer === true ? { runtime: "terminal" as const } : {}),
      })
      draft.message("reviewer", "review-request", reviewRequest(team))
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
      // O8 run 4: a worker submitted "waiting for the answer" while the answer was queued for it;
      // the result ended its task, and the answer never reached it.
      if (team.messages.some((m) => m.to === agent.id && m.kind === "answer" && !answerReached(agent, m))) {
        return reject(
          agent.runtime === "terminal"
            ? "the answer to your question is waiting: read it with `c3code check`, then submit your result"
            : "the answer to your question is waiting: end your turn now without a result, and it comes in your next turn",
        )
      }
      draft.add({ _tag: "ResultSubmitted", taskId, summary: command.summary })
      return accept(draft.message("lead", "result", { taskId, summary: command.summary }).events)
    }
    case "SubmitReview": {
      const review = {
        verdict: command.verdict,
        summary: command.summary,
        ...(command.comments === undefined || command.comments.length === 0 ? {} : { comments: command.comments }),
      }
      if (team.review !== null) return same(team.review, review) ? accept([]) : reject("already reviewed")
      draft.add({ _tag: "ReviewSubmitted", ...review })
      return accept(draft.message("lead", "review", review).events)
    }
    case "ReportProgress": {
      if (agent.taskId === null) return reject("this agent has no task")
      return accept(draft.message("lead", "progress", { taskId: agent.taskId, text: command.text }).events)
    }
    case "RequestRework":
      return rework(team, draft, command.taskId, command.note, "lead", false)
    case "ProposeResolution": {
      const conflict = team.git?.merge.conflict ?? null
      if (conflict === null) return reject("there is no merge conflict")
      if (conflict.proposal === command.text) return accept([])
      if (conflict.by !== null) return reject("the user has already decided how to resolve it")
      return accept(draft.add({ _tag: "ResolutionProposed", text: command.text }).events)
    }
  }
}

/**
 * M6: sends a delivered task back to its worker, in a new session, in the same worktree.
 * At most MAX_REWORKS per team, by the lead or the user; then the user decides.
 */
const rework = (team: Team, draft: Draft, taskId: string, note: string, by: "lead" | "user", agreed: boolean) => {
  const git = team.git
  if (git === null) return reject("this team has no repository")
  if (team.status !== "active") return reject("the team is not active")
  const contract = team.approved?.plan.tasks.find((t) => t.taskId === taskId)
  if (contract === undefined) return reject("no such task in the approved plan")
  if (git.reworks >= MAX_REWORKS)
    return reject(`this team has had ${MAX_REWORKS} reworks; the user decides what happens next`)
  if (own(team.results, taskId) === undefined) return reject("this task has not delivered a result")
  const worker = workerOf(team, taskId)
  if (worker === undefined || !hasEnded(worker.process)) return reject("its worker has not finished yet")
  if (git.save?.status === "requested") return reject("a save is in progress")
  // A task in a conflict is done again on the merged result, with the conflict in its files:
  // as an ordinary rework, markers left in them would no longer be looked for.
  const open = git.merge.conflict
  const conflicted = open?.taskId === taskId || markersLeft(taskGit(git, taskId)).length > 0
  if (conflicted && !agreed) {
    if (by === "lead") return reject("this task is in a merge conflict; propose a resolution, and the user decides")
    if (open?.taskId !== taskId) return reject("another task's conflict has to be resolved first")
    if (open.by === "user") return reject("you chose to resolve this task's conflict yourself")
  }
  const conflict = agreed || conflicted
  const files = conflict ? (git.merge.conflict?.files ?? []) : []
  draft.add({ _tag: "ReworkRequested", taskId, note, by, conflict })
  draft.add({ _tag: "AgentRelaunchRequested", agentId: worker.id })
  // O5-2: of the review's comments, the worker gets those on files in its own scope.
  const review =
    team.review?.comments === undefined
      ? team.review
      : {
          ...team.review,
          comments: team.review.comments.filter((c) => outsideScope([c.path], contract.scope).length === 0),
        }
  // A "task" message, so the worker starts on it as on its first task.
  draft.message(worker.id, "task", {
    ...contract,
    ...withDecisions(userDecisions(team, taskId), REWORK_DECISIONS_NOTE[by]),
    rework: {
      number: git.reworks + 1,
      note,
      review,
      conflictFiles: files,
      instructions: files.length === 0 ? REWORK_INSTRUCTIONS[by] : CONFLICT_INSTRUCTIONS,
    },
  })
  // M8 run 2: the lead was not told and called the user's rework one "nobody asked for".
  if (by === "user") draft.message("lead", "rework", { taskId, by, note, number: git.reworks + 1, conflict })
  return accept(draft.events)
}

/** M6: the user's Git commands. */
const decideGit = (team: Team, command: Exclude<Command, AgentCommand>): Decision | null => {
  const draft = new Draft(team)
  const git = team.git
  const task = (taskId: string) => (git === null ? null : taskGit(git, taskId))
  switch (command._tag) {
    case "AcceptOutOfScope": {
      const record = task(command.taskId)?.record ?? null
      if (record === null || record.outside.length === 0) return reject("this task has no files outside its scope")
      if (task(command.taskId)!.outsideAccepted) return accept([])
      return accept(draft.add({ _tag: "OutOfScopeAccepted", taskId: command.taskId }).events)
    }
    case "ConfirmUnapproved": {
      const u = task(command.taskId)?.record?.unapproved ?? null
      if (u === null || u.files.length + u.tools.length === 0)
        return reject("this task has no changes without approval")
      if (task(command.taskId)!.unapprovedConfirmed) return accept([])
      return accept(draft.add({ _tag: "UnapprovedConfirmed", taskId: command.taskId }).events)
    }
    case "ReworkTask":
      return rework(team, draft, command.taskId, command.note, "user", false)
    case "ResolveConflict": {
      const conflict = git?.merge.conflict ?? null
      if (conflict === null) return reject("there is no merge conflict")
      if (conflict.by === command.by) return accept([])
      if (conflict.by !== null) return reject("you have already decided how to resolve it")
      if (command.by === "agent") {
        if (conflict.proposal === null) return reject("the lead has not proposed a resolution")
        draft.add({ _tag: "ResolutionChosen", by: "agent" })
        return rework(team, draft, conflict.taskId, conflict.proposal, "user", true)
      }
      return accept(draft.add({ _tag: "ResolutionChosen", by: "user" }).events)
    }
    case "MarkResolved": {
      const conflict = git?.merge.conflict ?? null
      if (conflict?.by !== "user" || conflict.path === null)
        return reject("there is no conflict worktree for you to resolve")
      return accept(draft.add({ _tag: "ResolutionSubmitted", request: conflict.request + 1 }).events)
    }
    case "RetryGitStep":
      if (git?.blocked === null || git === null) return reject("nothing is waiting for you")
      return accept(draft.add({ _tag: "GitUnblocked", rerecord: command.rerecord }).events)
    case "SaveResult": {
      if (git === null || git.base === null) return reject("this team has no repository")
      if (team.mode !== "direct" && git.save?.status === "saved" && git.save.branch === command.branch)
        return accept([], { saved: git.save.commit })
      if (team.effects.length > 0) return reject(EFFECT_WAITING)
      if (git.save?.status === "requested") return reject("a save is in progress")
      if (git.blocked !== null) return reject(`a check failed and is waiting for you: ${git.blocked.reason}`)
      const direct = team.mode === "direct"
      if (!direct && command.message !== undefined) return reject("only a direct task's save takes a commit message")
      const unsavable = direct ? directUnsavable(team, git) : null
      if (unsavable !== null) return reject(unsavable)
      if (!direct && !allMerged(team, git)) return reject("the merged result does not hold every task yet")
      if (team.approved?.plan.reviewer != null && !reviewCurrent(git)) {
        return reject("the merged result has no current review")
      }
      if (!git.merge.newFilesComplete) return reject("the result adds too many files to list for confirmation")
      if (!same(command.newFiles.toSorted(), git.merge.newFiles.toSorted())) {
        return reject("the new files do not match the list C3Code showed; look at them again")
      }
      const request = (git.save?.request ?? 0) + 1
      draft.add({
        _tag: "SaveRequested",
        request,
        branch: command.branch,
        newFiles: command.newFiles.toSorted(),
        ...(direct ? { from: git.merge.commit! } : {}),
        ...(command.message === undefined ? {} : { message: command.message }),
      })
      return accept(draft.events, { request })
    }
    default:
      return null
  }
}

const unfinished = (team: Team, agent: Agent): boolean =>
  agent.role === "lead" ||
  agent.role === "solo" ||
  (agent.role === "worker" && agent.taskId !== null && own(team.results, agent.taskId) === undefined) ||
  (agent.role === "reviewer" && team.review === null)

/** M6: why a reviewer's request was refused. */
export const REVIEWER_READS_ONLY = "The reviewer only reads the merged result; C3Code refuses changes and commands."

/** Told to an agent whose approved actions may or may not have run before a stop. */
export const UNCERTAIN_NOTE =
  "These actions were approved before the stop, but C3Code did not see them finish, so they may or may not have run. Check before doing them again. Doing one again needs a new approval."

/** What an agent in a new session is told first (plan 4.4). The state follows it. */
export const NEW_SESSION_NOTE =
  "C3Code was stopped or restarted, and the user chose to continue. This is a new session, so your earlier conversation is not available. The rest of this message is the team's state so far. Carry on from there, and do not redo what is already done."

/** What the lead was told of an earlier task's work with the goal, if anything. */
const earlierWorkOf = (team: Team): { readonly earlierWork?: unknown } => {
  const goal = team.messages.find((m) => m.to === "lead" && m.kind === "goal")?.body
  const { earlierWork: told } = (goal ?? {}) as { readonly earlierWork?: unknown }
  return told === undefined ? {} : { earlierWork: told }
}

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
      ...earlierWorkOf(team),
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
    return { ...intro, ...reviewRequest(team), ...(fresh ? { plan: team.approved?.plan ?? null } : {}) }
  }
  // Approved before the stop, but not seen to finish: the agent must ask again (M3 plan 3.5).
  const uncertain = team.approvals.filter((a) => a.agentId === agent.id && a.state === "uncertain")
  const uncertainActions =
    uncertain.length > 0 ? { uncertainActions: uncertain.map((a) => a.request), uncertainNote: UNCERTAIN_NOTE } : {}
  if (agent.role === "solo") {
    // `fresh`: the conversation is added when this is sent (`beginTurn` in the server's executor.ts),
    // so it is not saved a second time here.
    const told = fresh ? { session: "new", note: SOLO_SESSION_NOTE, task: team.goal } : { note: SOLO_AGAIN_NOTE }
    return { ...told, ...uncertainActions }
  }
  const contract: TaskContract | undefined = team.approved?.plan.tasks.find((t) => t.taskId === agent.taskId)
  return {
    ...intro,
    contract,
    questions: team.questions.filter((q) => q.agentId === agent.id),
    ...(fresh && agent.taskId !== null ? withDecisions(userDecisions(team, agent.taskId), DECISIONS_NOTE) : {}),
    ...uncertainActions,
  }
}

const cannotRunInTerminal = (provider: string) => `${provider} cannot run in a terminal on this server`

const decideUser = (team: Team, command: Exclude<Command, AgentCommand>, context: DecideContext): Decision => {
  const draft = new Draft(team)
  if (command._tag === "CreateTeam") {
    if (team.exists) return reject("this team already exists")
    const capabilities = context.capabilities(command.lead)
    if (!capabilities.roles.includes("lead")) return reject(`${command.lead} cannot be the lead`)
    const terminal = command.leadRuntime === "terminal"
    if (terminal && context.terminals?.(command.lead) !== true) return reject(cannotRunInTerminal(command.lead))
    const { from } = command
    const { source } = context
    const notFrom = from === undefined ? null : notStartable(source, from.commit)
    if (notFrom !== null) return reject(notFrom)
    draft.add({
      _tag: "TeamCreated",
      goal: command.goal,
      lead: command.lead,
      ...(terminal ? { leadRuntime: "terminal" } : {}),
      ...(from === undefined ? {} : { from: { ...from, base: source!.git!.base! } }),
    })
    if (context.git === true) draft.add({ _tag: "GitEnabled" })
    draft.add({
      _tag: "AgentRequested",
      agentId: "lead",
      role: "lead",
      provider: command.lead,
      taskId: null,
      capabilities,
      ...(terminal ? { runtime: "terminal" as const } : {}),
    })
    const earlier = from === undefined ? {} : { earlierWork: earlierWork(source!) }
    return accept(draft.message("lead", "goal", { goal: command.goal, ...earlier }).events)
  }
  if (command._tag === "StartDirect") {
    if (team.exists) return reject("this team already exists")
    const { provider, task } = command
    const capabilities = context.capabilities(provider)
    if (!capabilities.roles.includes("solo")) return reject(`${provider} cannot work on a task alone`)
    const terminal = command.runtime === "terminal"
    if (terminal && context.terminals?.(provider) !== true) return reject(cannotRunInTerminal(provider))
    draft.add({
      _tag: "TeamCreated",
      goal: task,
      lead: provider,
      ...(terminal ? { leadRuntime: "terminal" } : {}),
      mode: "direct",
    })
    if (context.git === true) draft.add({ _tag: "GitEnabled" })
    draft.add({
      _tag: "AgentRequested",
      agentId: SOLO_AGENT,
      role: "solo",
      provider,
      taskId: SOLO_TASK,
      capabilities,
      ...(terminal ? { runtime: "terminal" as const } : {}),
    })
    return accept(draft.message(SOLO_AGENT, "goal", { goal: task }).events)
  }
  if (!team.exists) return reject("no such team")
  const gitDecision = decideGit(team, command)
  if (gitDecision !== null) return gitDecision
  switch (command._tag) {
    case "DecidePlan": {
      if (team.status !== "active") return reject("the team is not active")
      if (team.pending === null || team.pending.version !== command.version) {
        return reject("this is not the plan version waiting for approval")
      }
      // M6: the repository was checked for this version, and the user saw every warning.
      if (team.git !== null && command.approve) {
        const inspection = team.git.inspection
        if (inspection?.version !== command.version) return reject("C3Code is still checking the repository")
        if (inspection.refused !== null) return reject(`the repository cannot be used: ${inspection.refused}`)
        const missing = [...new Set(inspection.warnings.map((w) => w.kind))].filter(
          (kind) => !(command.acknowledged ?? []).includes(kind),
        )
        if (missing.length > 0) return reject(`acknowledge these warnings first: ${missing.join(", ")}`)
      }
      // M7: another agent for some tasks, chosen when approving. Each must be able to work.
      const chosen = command.providers ?? {}
      const chosenIds = Object.keys(chosen)
      if (chosenIds.length > 0) {
        if (!command.approve) return reject("agents can be changed only when approving")
        const tasks = new Set(team.pending.plan.tasks.map((t) => t.taskId))
        for (const taskId of chosenIds) {
          if (!tasks.has(taskId)) return reject(`the plan has no task ${taskId}`)
          const provider = own(chosen, taskId)!
          if (!context.capabilities(provider).roles.includes("worker")) return reject(`${provider} cannot be a worker`)
        }
      }
      // O5-3: the agents the user chose to run in a terminal, each by a provider that can here.
      const inTerminal = command.inTerminal
      const anyTerminal = inTerminal !== undefined && (inTerminal.tasks.length > 0 || inTerminal.reviewer)
      if (anyTerminal) {
        if (!command.approve) return reject("how agents run can be chosen only when approving")
        const plan = team.pending.plan
        for (const taskId of new Set(inTerminal.tasks)) {
          const task = plan.tasks.find((t) => t.taskId === taskId)
          if (task === undefined) return reject(`the plan has no task ${taskId}`)
          const provider = own(chosen, taskId) ?? task.provider
          if (context.terminals?.(provider) !== true) return reject(cannotRunInTerminal(provider))
        }
        if (inTerminal.reviewer) {
          if (plan.reviewer === null) return reject("the plan has no reviewer")
          if (context.terminals?.(plan.reviewer) !== true) return reject(cannotRunInTerminal(plan.reviewer))
        }
      }
      const terminalChoice = anyTerminal
        ? { inTerminal: { tasks: [...new Set(inTerminal.tasks)], reviewer: inTerminal.reviewer } }
        : {}
      draft.add({
        _tag: "PlanDecided",
        version: command.version,
        approved: command.approve,
        note: command.note,
        ...(chosenIds.length > 0 ? { providers: chosen } : {}),
        ...terminalChoice,
      })
      // Every worktree starts from what the user saw when approving the first plan.
      const inspected = team.git?.inspection ?? null
      if (command.approve && team.git !== null && team.git.base === null && inspected?.head != null) {
        draft.add({ _tag: "BaseRecorded", commit: inspected.head, configHash: inspected.configHash ?? "" })
      }
      draft.message("lead", command.approve ? "plan-approved" : "plan-rejected", {
        version: command.version,
        note: command.note,
        ...(chosenIds.length > 0 ? { providers: chosen } : {}),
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
      if (team.mode === "direct") return reject("this task has no lead; send the message to its agent")
      if (team.status !== "active") return reject("the team is not active")
      return accept(draft.message("lead", "user", { text: command.text }).events)
    case "SendToAgent": {
      if (team.status !== "active") return reject("the team is not active")
      const agent = own(team.agents, command.agentId)
      if (agent === undefined) return reject("no such agent")
      if (agent.role === "lead") return reject("send a message to the lead with SendToLead")
      draft.message(agent.id, "user", { text: command.text })
      if (team.mode === "direct") return accept(draft.events)
      // The lead gets the same text, so it knows what the user told its team.
      return accept(draft.message("lead", "user", { text: command.text, sentTo: agent.id }).events)
    }
    case "EditQueuedMessage":
    case "DeleteQueuedMessage": {
      const message = team.messages.find((m) => m.id === command.messageId)
      if (message === undefined || message.kind !== "user") return reject("only the user's own messages can be changed")
      if (message.delivery !== "queued" && message.delivery !== "unsent") {
        return reject("only a message that has not started to be sent can be changed")
      }
      if (command._tag === "DeleteQueuedMessage") {
        return accept(draft.add({ _tag: "MessageDeleted", messageId: message.id }).events)
      }
      const body = typeof message.body === "object" && message.body !== null ? message.body : {}
      return accept(
        draft.add({ _tag: "MessageEdited", messageId: message.id, body: { ...body, text: command.text } }).events,
      )
    }
    case "StopAgent": {
      if (team.status !== "active") return reject("the team is not active")
      const agent = own(team.agents, command.agentId)
      if (agent === undefined) return reject("no such agent")
      if (agent.role === "lead") return reject("to stop the lead, stop the team")
      if (hasEnded(agent.process) || agent.stopRequested) return accept([])
      draft.add({ _tag: "AgentStopRequested", agentId: agent.id })
      // Never started: nothing to check.
      if (agent.process === "requested")
        draft.end(own(draft.team.agents, agent.id)!, "stopped", PROCESS_DETAIL.neverStarted)
      return accept(draft.events)
    }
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
    case "MarkIdle": {
      const agent = own(team.agents, command.agentId)
      if (agent === undefined || !isCurrentAgent(team, agent.id, command.launchId) || agent.runtime !== "terminal") {
        return reject("this agent is not running in a terminal")
      }
      const launch = { agentId: agent.id, launchId: command.launchId }
      if (agent.draft) draft.add({ _tag: "DraftObserved", ...launch, draft: false })
      if (agent.activity?.state !== "idle") {
        const { session = null, prompt = null } = agent.activity ?? {}
        draft.add({
          _tag: "ActivityObserved",
          ...launch,
          activity: { state: "idle", waitingFor: null, tool: null, source: "user", at: null, session, prompt },
        })
      }
      if (agent.turn !== null) {
        // Typed, but never seen to be taken: it may or may not have arrived.
        const ids = team.messages.filter((m) => m.to === agent.id && m.delivery === "sending").map((m) => m.id)
        if (ids.length > 0) draft.add({ _tag: "MessagesHeld", messageIds: ids, delivery: "unknown" })
        // At its prompt, it is done with the turn. "Interrupted" would hold the next messages back.
        draft.add({ _tag: "TurnEnded", ...launch, turnId: agent.turn.id, outcome: "completed" })
      }
      return accept(draft.events)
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
      // What a hook tells the CLI always has room for the note (O6).
      const inReply = approval.ask !== undefined || agent.capabilities.denyNoteInReply
      for (const event of afterAnswer(team, agent, approval)) draft.add(event)
      if (!command.approve && command.note !== null && !inReply) {
        draft.message(agent.id, "approval-denied", {
          approvalId: approval.id,
          request: approval.request,
          note: command.note,
        })
      }
      return accept(draft.events, { approvalId: approval.id, approve: command.approve })
    }
    case "AnswerInTerminal": {
      const approval = team.approvals.find((a) => a.id === command.approvalId)
      if (approval === undefined) return reject("no such request")
      if (approval.state !== "pending") return reject("this request is not waiting for an answer")
      if (approval.ask?._tag !== "Question") return reject("this request has no question in a terminal")
      return accept(draft.add({ _tag: "ApprovalSettled", approvalId: approval.id, state: "voided" }).events)
    }
    case "SettleEffect": {
      const effect = team.effects.find((e) => e.id === command.effectId)
      if (effect === undefined) return reject("this step is not waiting for you")
      const settled = accept(draft.add({ _tag: "EffectSettled", effectId: effect.id, choice: command.choice }).events)
      // Redo: the same step goes into the outbox again, and checks the state again before it acts.
      return command.choice === "redo" && settled._tag === "Accepted"
        ? { ...settled, intents: [effect.intent] }
        : settled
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

/** O4: a terminal launch that may still report. Its first reports can come before its process is saved. */
/**
 * Whether a message has reached the agent: in a chat once a turn was sent with it (the agent can
 * act on it before C3Code hears that the turn started); in a terminal once the agent read it (a
 * typed note only says that mail is waiting). Deleted ones never will.
 */
const answerReached = (agent: Agent, m: Team["messages"][number]) =>
  m.delivery === "deleted" ||
  (agent.runtime === "terminal"
    ? m.read
    : m.read ||
      m.delivery === "delivered" ||
      m.delivery === "unknown" ||
      (m.delivery === "sending" && m.turnId !== null && m.turnId === agent.turn?.id))

const watched = (a: Agent) => a.runtime === "terminal" && (a.process === "starting" || a.process === "running")

/** An agent with a launch asked for, starting or running. */
const atWork = (a: Agent) => a.process === "requested" || a.process === "starting" || a.process === "running"

const decideSystem = (team: Team, command: Exclude<Command, AgentCommand>): Decision => {
  const draft = new Draft(team)
  if (command._tag === "Recover") {
    if (!team.exists || team.status === "stopped" || team.status === "interrupted") return accept([])
    // O3: a launch found still running (a terminal ptyd holds) is kept as it is.
    const kept = new Set(command.kept ?? [])
    const isKept = (agent: Agent) => agent.process === "running" && agent.launchId !== null && kept.has(agent.launchId)
    const agents = Object.values(team.agents)
    const lost = agents.filter((a) => atWork(a) && !isKept(a))
    // The team goes on only if every agent that was at work is still at work.
    const goesOn = kept.size > 0 && agents.some(isKept) && lost.length === 0
    if (team.status === "active" && !goesOn) draft.add({ _tag: "TeamStatusChanged", status: "interrupted" })
    for (const agent of agents) {
      if (isKept(agent)) continue
      if (agent.process === "requested") {
        draft.end(agent, "interrupted", PROCESS_DETAIL.restartedBeforeStart)
      } else if (agent.process === "starting" || agent.process === "running") {
        draft.end(agent, "unknown", PROCESS_DETAIL.restartedUnchecked)
      }
    }
    return accept(draft.events)
  }
  if (command._tag === "RecordCheckpointSkipped") {
    const known = team.approved?.plan.tasks.some((t) => t.taskId === command.taskId) === true
    if (team.git === null || !known) return reject("no such task")
    const { taskId, attempt, stage, reason } = command
    return accept(draft.add({ _tag: "CheckpointSkipped", taskId, attempt, stage, reason }).events)
  }
  if (command._tag === "RecordEffect") {
    if (team.effects.some((e) => e.id === command.effectId)) return accept([])
    const { effectId, intent, state, detail, attempts } = command
    return accept(draft.add({ _tag: "EffectHeld", effectId, intent, state, detail, attempts }).events)
  }
  if (command._tag === "RecordScope") {
    if (own(team.results, command.taskId) === undefined) return reject("this task has no result")
    if (own(team.scopes, command.taskId) !== undefined) return accept([])
    const { taskId, changed, outside } = command
    return accept(draft.add({ _tag: "ScopeChecked", taskId, changed, outside }).events)
  }
  const gitDecision = decideGitSystem(team, command)
  if (gitDecision !== null) return gitDecision
  // Only the user may continue an agent.
  if (command._tag === "ContinueAgent" || command._tag === "MarkIdle") return reject("not a system command")
  if (!("launchId" in command) && command._tag !== "RecordWorktree") return reject("not a system command")
  if (!("agentId" in command)) return reject("not a system command")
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
      ...(command.runtime === "terminal" ? { runtime: "terminal" as const } : {}),
      ...(command.hooks === undefined ? {} : { hooks: command.hooks }),
      ...(command.access === undefined ? {} : { access: command.access }),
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
      const { ask } = command
      if (ask !== undefined && agent.runtime !== "terminal") return reject("this agent is not in a terminal")
      // A terminal's first calls can come before its process is saved (O4).
      const current =
        isCurrentAgent(team, agent.id, command.launchId) ||
        (ask !== undefined && team.status === "active" && watched(agent))
      if (!current) return reject("this agent is not active")
      const launch = { agentId: agent.id, launchId: command.launchId }
      const repeat = team.approvals.find((a) => a.launchId === command.launchId && a.key === command.key)
      if (repeat !== undefined) return accept([], { approvalId: repeat.id })
      // Outside a turn C3Code started, nothing may be asked for, except in a terminal, where the
      // user also gives the agent work directly.
      if (agent.turn === null && ask === undefined) return reject("C3Code has not started a turn for this agent")
      const approvalId = `a${team.approvals.length + 1}`
      draft.add({
        _tag: "ApprovalRequested",
        ...launch,
        approvalId,
        key: command.key,
        turnId: agent.turn?.id ?? "",
        request: command.request,
        ...(ask === undefined ? {} : { ask }),
      })
      // M6 plan 2.6: the reviewer only reads. Its requests are refused here, not sent to the user.
      // In a terminal it has its CLI's own abilities, and the user could always approve there (O5-3).
      if (team.git !== null && agent.role === "reviewer" && ask === undefined) {
        draft.add({ _tag: "ApprovalDecided", approvalId, approve: false, note: REVIEWER_READS_ONLY })
      }
      return accept(draft.events, { approvalId })
    }
    case "WithdrawApproval": {
      const approval = team.approvals.find((a) => a.launchId === command.launchId && a.key === command.key)
      if (approval?.state !== "pending") return accept([])
      return accept(draft.add({ _tag: "ApprovalSettled", approvalId: approval.id, state: "voided" }).events)
    }
    case "RecordActionDone": {
      const approval = team.approvals.find((a) => a.launchId === command.launchId && a.key === command.key)
      if (approval?.state === "done") return accept([])
      if (approval?.state !== "approved") return reject("this action was not approved")
      return accept(draft.add({ _tag: "ApprovalSettled", approvalId: approval.id, state: "done" }).events)
    }
    case "RecordSaid": {
      if (!isCurrentAgent(team, agent.id, command.launchId)) return reject("this agent is not active")
      if (agent.turn === null) return reject("this agent is not in a turn")
      const { launchId, text } = command
      return accept(draft.add({ _tag: "AgentSaid", agentId: agent.id, launchId, turnId: agent.turn.id, text }).events)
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
      // O3: a terminal launch's first turn is begun before its program starts, because the
      // turn's messages are part of the command line. It is saved first, like every turn.
      const first =
        team.status === "active" && agent.runtime === "terminal" && agent.process === "starting" && agent.turn === null
      if (!first && !isCurrentAgent(team, agent.id, command.launchId)) return reject("this agent is not active")
      if (!first && !agent.ready) return reject("this agent's tools have not been checked")
      if (agent.paused !== null) return reject("this agent is waiting for the user")
      if (agent.turn !== null) return reject("this agent is still working")
      if (!first && agent.runtime === "terminal" && !mayType(agent)) {
        return reject("this agent's terminal is not at an empty prompt")
      }
      // O5-2: only a message to act on starts a turn; those only recorded go with it.
      const queued = team.messages.filter((m) => m.to === agent.id && m.delivery === "queued")
      if (!queued.some((m) => !isRecordOnly(m.kind))) return reject("there is nothing to send")
      draft.add({
        _tag: "TurnSending",
        agentId: agent.id,
        launchId: command.launchId,
        turnId: command.turnId,
        messageIds: queued.map((m) => m.id),
      })
      // A terminal's first turn is its command line, so its text is shown in full there.
      if (first) draft.add({ _tag: "MessagesRead", agentId: agent.id, messageIds: queued.map((m) => m.id) })
      // The user's word covers this one moment: with no hooks, nothing will say what comes next.
      if (agent.activity?.source === "user") {
        draft.add({
          _tag: "ActivityObserved",
          agentId: agent.id,
          launchId: command.launchId,
          activity: { ...agent.activity, state: "unknown" },
        })
      }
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
          // The provider refused this turn, so its messages never reached the agent. In a running
          // terminal they may have been typed, and nobody saw whether they were taken.
          const ids = team.messages.filter((m) => m.turnId === turnId).map((m) => m.id)
          const typed = agent.runtime === "terminal" && agent.process === "running"
          draft.add({ _tag: "MessagesHeld", messageIds: ids, delivery: typed ? "unknown" : "unsent" })
        }
      }
      return accept(draft.add({ _tag: "TurnEnded", ...launch, turnId, outcome }).events)
    }
    case "RecordHook": {
      if (!watched(agent)) return reject("this agent is not running in a terminal")
      const { launchId, fact, at, action } = command
      return accept([
        ...observeHook(agent, launchId, fact, at),
        ...settledAsks(team, agent, launchId, fact, action ?? null),
      ])
    }
    case "CheckMail": {
      if (!isCurrentAgent(team, agent.id, command.launchId)) return reject("this agent is not active")
      const unread = team.messages.filter(
        (m) =>
          m.to === agent.id &&
          !m.read &&
          (m.delivery === "queued" ||
            m.delivery === "sending" ||
            m.delivery === "delivered" ||
            m.delivery === "unknown"),
      )
      if (unread.length > 0) draft.add({ _tag: "MessagesRead", agentId: agent.id, messageIds: unread.map((m) => m.id) })
      return accept(
        draft.events,
        unread.map((m) => ({ id: m.id, kind: m.kind, body: m.body })),
      )
    }
    case "RecordDraft":
      if (!watched(agent)) return reject("this agent is not running in a terminal")
      if (agent.draft) return accept([])
      return accept(
        draft.add({ _tag: "DraftObserved", agentId: agent.id, launchId: command.launchId, draft: true }).events,
      )
    case "RecordProgramStatus": {
      if (!watched(agent)) return reject("this agent is not running in a terminal")
      const { status, launchId } = command
      if (agent.programStatus?.state === status.state && agent.programStatus.kind === status.kind) return accept([])
      return accept(draft.add({ _tag: "ProgramStatusObserved", agentId: agent.id, launchId, status }).events)
    }
    case "StopAtWorkLimit": {
      const { launchId, turnId, limitMs } = command
      // Counted a moment ago: it may have ended the turn, begun another, or asked the user since.
      if ((agent.turn?.id ?? null) !== turnId || workState(team, agent) !== "working") {
        return reject("this agent is no longer in the work that was counted")
      }
      return accept(draft.add({ _tag: "WorkLimitReached", agentId: agent.id, launchId, limitMs }).events)
    }
    case "RecordEnd":
      if (!mayBeAlive(agent.process)) return accept([])
      if (!command.confirmed) {
        if (agent.process === "unknown" && agent.detail === command.detail) return accept([])
        return accept(draft.end(agent, "unknown", command.detail).events)
      }
      // Stopped at the work limit after it had delivered: nothing is left for the user to decide.
      if (team.status === "active" && agent.workLimit != null && !unfinished(team, agent))
        return accept(draft.end(agent, "finished", command.detail).events)
      if (team.status === "stopping" || agent.stopRequested)
        return accept(draft.end(agent, "stopped", command.detail).events)
      // M6: a worker or reviewer that has done its work and was ended has finished, not been interrupted.
      if (team.git !== null && !unfinished(team, agent))
        return accept(draft.end(agent, "finished", command.detail).events)
      return accept(draft.end(agent, "interrupted", command.detail).events)
    default:
      return reject("not a system command")
  }
}

/** A save not finished yet. "uncertain": the server stopped during it, and the user may redo it (R3). */
const saveOpen = (status: NonNullable<NonNullable<Team["git"]>["save"]>["status"]) =>
  status === "requested" || status === "uncertain"

/** M6: what the outbox executor found in the repository. */
const decideGitSystem = (team: Team, command: Exclude<Command, AgentCommand>): Decision | null => {
  const git = team.git
  const draft = new Draft(team)
  switch (command._tag) {
    case "RecordInspection": {
      const { version, head, refused, warnings, configHash } = command
      const inspected = { _tag: "RepoInspected", version, head, refused, warnings, configHash } as const
      if (team.mode === "direct") {
        if (directInspection(team) !== version) return reject("this check is no longer waited for")
        draft.add(inspected)
        if (refused !== null || head === null) {
          // Nothing was started. The user corrects the repository and continues.
          const agent = own(draft.team.agents, SOLO_AGENT)!
          return accept(draft.end(agent, "interrupted", PROCESS_DETAIL.repoRefused).events)
        }
        // Warnings are shown on the task and do not hold it back (DIRECT-TASK-DESIGN.md 6, question 1).
        return accept(draft.add({ _tag: "BaseRecorded", commit: head, configHash: configHash ?? "" }).events)
      }
      if (git === null || team.pending?.version !== version) return reject("this plan is no longer waiting")
      if (git.inspection?.version === version) return accept([])
      return accept(draft.add(inspected).events)
    }
    case "RecordStartupFiles": {
      const agent = own(team.agents, command.agentId)
      if (git === null || agent?.taskId == null) return reject("no such worker")
      const known = taskGit(git, agent.taskId).startupFiles
      const files = command.files.filter((f) => !known.includes(f))
      if (files.length === 0) return accept([])
      return accept(draft.add({ _tag: "StartupFilesRecorded", agentId: agent.id, files }).events)
    }
    case "RecordTask": {
      if (git === null) return reject("this team has no repository")
      const task = taskGit(git, command.taskId)
      if (task.attempt !== command.attempt) return reject("this is an earlier attempt")
      if (task.record !== null) return task.record.commit === command.commit ? accept([]) : reject("already recorded")
      if (own(team.results, command.taskId) === undefined) return reject("this task has no result")
      const { taskId, attempt, commit, changed, outside, unapproved, ignoredHash, ignoredComplete, markers } = command
      const recorded = { taskId, attempt, commit, changed, outside, unapproved, ignoredHash, ignoredComplete, markers }
      draft.add({ _tag: "TaskRecorded", ...recorded })
      return accept(draft.reopenConflict().events)
    }
    case "RecordSnapshot": {
      if (git === null || team.mode !== "direct") return reject("this is not a direct task")
      const { attempt, commit, changed, unapproved, newFiles, newFilesComplete } = command
      if (taskGit(git, SOLO_TASK).attempt !== attempt) return reject("this is an earlier snapshot")
      if (!snapshotDue(team)) return accept([])
      draft.add({
        _tag: "TaskRecorded",
        taskId: SOLO_TASK,
        attempt,
        commit,
        changed,
        outside: [],
        unapproved,
        // Ignored files are not compared: nothing in a direct task waits for them.
        ignoredHash: "",
        ignoredComplete: false,
        markers: [],
      })
      if (git.merge.commit !== commit) {
        const entries = [{ taskId: SOLO_TASK, commit, result: commit }]
        draft.add({ _tag: "MergeRecorded", entries, commit, newFiles, newFilesComplete })
      }
      return accept(draft.events)
    }
    case "RecordMerge": {
      if (git === null) return reject("this team has no repository")
      if (git.merge.commit === command.commit && same(git.merge.entries, command.entries)) return accept([])
      const { entries, commit, newFiles, newFilesComplete } = command
      draft.add({ _tag: "MergeRecorded", entries, commit, newFiles, newFilesComplete })
      return accept(draft.reopenConflict().events)
    }
    case "RecordConflict": {
      if (git === null) return reject("this team has no repository")
      if (git.merge.conflict?.taskId === command.taskId && git.merge.conflict.at === command.at) return accept([])
      const { entries, at, taskId, files } = command
      draft.add({ _tag: "ConflictFound", entries, at, taskId, files })
      return accept(draft.message("lead", "conflict", { taskId, files }).events)
    }
    case "RecordGitBlocked": {
      if (git === null) return reject("this team has no repository")
      if (git.blocked !== null) return accept([])
      const { operation, reason, tasks } = command
      return accept(draft.add({ _tag: "GitBlocked", operation, reason, tasks }).events)
    }
    case "RecordReworkPrepared": {
      const task = git === null ? null : taskGit(git, command.taskId)
      if (task?.prepare !== "conflict" || task.attempt !== command.attempt) return accept([])
      return accept(draft.add({ _tag: "ReworkPrepared", taskId: command.taskId, attempt: command.attempt }).events)
    }
    case "RecordReviewWorktree": {
      if (git === null) return reject("this team has no repository")
      if (git.review?.commit === command.commit) return accept([])
      draft.add({ _tag: "ReviewWorktreeCreated", commit: command.commit, path: command.path })
      const reviewer = own(team.agents, "reviewer")
      // M8 run 5: the lead asked for the review when every task had a result, and reworks
      // followed. A request the reviewer has not been sent yet gets the results as they are now.
      const request = reviewRequest(team)
      for (const m of team.messages) {
        const waiting = m.delivery === "queued" || m.delivery === "unsent"
        if (m.to === "reviewer" && m.kind === "review-request" && waiting && !same(m.body, request)) {
          draft.add({ _tag: "MessageEdited", messageId: m.id, body: request })
        }
      }
      // A new result after a review: the same reviewer looks again, in a new session.
      if (reviewer !== undefined && hasEnded(reviewer.process)) {
        draft.add({ _tag: "ReviewRequested" })
        if (team.status === "active") {
          draft.add({ _tag: "AgentRelaunchRequested", agentId: reviewer.id })
          draft.message(reviewer.id, "review-request", request)
        }
      }
      return accept(draft.events)
    }
    case "RecordReviewCheck":
      if (git?.review?.commit !== command.commit || git.review.status !== "ready") return accept([])
      return accept(draft.add({ _tag: "ReviewChecked", commit: command.commit, changed: command.changed }).events)
    case "RecordConflictWorktree": {
      const conflict = git?.merge.conflict ?? null
      if (conflict?.at !== command.at || conflict.path !== null) return accept([])
      return accept(draft.add({ _tag: "ConflictWorktreeCreated", at: command.at, path: command.path }).events)
    }
    case "RecordResolution": {
      const conflict = git?.merge.conflict ?? null
      if (conflict === null || conflict.request !== command.request) return accept([])
      if (command.commit === null)
        return accept(draft.add({ _tag: "ResolutionRejected", markers: command.markers }).events)
      return accept(draft.add({ _tag: "ConflictResolved", taskId: conflict.taskId, commit: command.commit }).events)
    }
    case "RecordSave":
      if (git?.save?.request !== command.request || !saveOpen(git.save.status)) return accept([])
      draft.add({
        _tag: "SaveRecorded",
        request: command.request,
        branch: command.branch,
        commit: command.commit,
        moved: command.moved,
      })
      return accept(draft.events)
    case "RecordSaveFailed":
      if (git?.save?.request !== command.request || !saveOpen(git.save.status)) return accept([])
      draft.add({
        _tag: "SaveFailed",
        request: command.request,
        reason: command.reason,
        uncertain: command.uncertain,
        ...(command.again === undefined ? {} : { again: command.again }),
        ...(command.configHash === undefined ? {} : { configHash: command.configHash }),
      })
      return accept(draft.events)
    default:
      return null
  }
}

const AGENT_COMMANDS: ReadonlySet<string> = new Set(Object.values(ROLE_COMMANDS).flat())
const isAgentCommand = (command: Command): command is AgentCommand => AGENT_COMMANDS.has(command._tag)

const decideCommand = (team: Team, actor: Actor, command: Command, context: DecideContext): Decision => {
  const late = lateReason(team, actor, command)
  if (late !== null) return { _tag: "Rejected", reason: late, late: true }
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

export const decide = (team: Team, actor: Actor, command: Command, context: DecideContext): Decision => {
  const decision = decideCommand(team, actor, command, context)
  if (decision._tag === "Rejected" || decision.events.length === 0) return decision
  const events = [...decision.events, ...nudges(decision.events.reduce(evolve, team), decision.events)]
  // A decision's own intents (the user's "redo" of a held step) come first.
  return { ...decision, events, intents: [...decision.intents, ...intentsFor(team, events.reduce(evolve, team))] }
}

export const REMINDER_TEXT =
  'You ended your turn without submitting a result or asking a question. If your task is done, run: c3code submit "<what you did and how you checked it>". If you cannot go on, run: c3code ask "<your question>". Then end your turn.'
const CHAT_REMINDER_TEXT =
  "You ended your turn without submitting a result or asking a question. If your task is done, call submit_result. If you cannot go on, call ask_lead. Then end your turn."
const CHAT_NO_RESULT_TEXT =
  "This worker ended its turn again without submitting a result, after C3Code reminded it once. The user was told."
export const NO_RESULT_TEXT =
  "This worker ended its turn again without submitting a result, after C3Code reminded it once. The user was told and can look at its terminal."

/**
 * O5: a worker in a terminal has no tool call that ends its turn, so it can stop with neither
 * a result nor a question. The first time, it is reminded; the next time, the lead is told,
 * and the user sees it (the web's "no-result" item). Nothing more is sent after that.
 * The same goes for a worker in a chat that resolves a conflict: C3Code refuses its result
 * while conflict markers are left, and it could stop there.
 */
const nudges = (team: Team, events: ReadonlyArray<Event>): ReadonlyArray<Event> => {
  if (team.status !== "active") return []
  const draft = new Draft(team)
  for (const event of events) {
    if (event._tag !== "TurnEnded" || event.outcome !== "completed") continue
    const agent = own(draft.team.agents, event.agentId)
    if (agent?.role !== "worker" || agent.process !== "running") continue
    const chat = agent.runtime !== "terminal"
    if (chat && conflictFilesOf(draft.team, agent.id).length === 0) continue
    if (agent.taskId === null || agent.turn !== null || agent.paused !== null) continue
    if (own(draft.team.results, agent.taskId) !== undefined) continue
    if (draft.team.questions.some((q) => q.agentId === agent.id && q.status !== "answered")) continue
    // A message to act on already waits for it, so it gets another turn anyway.
    if (
      draft.team.messages.some(
        (m) => m.to === agent.id && (m.delivery === "queued" || m.delivery === "sending") && !isRecordOnly(m.kind),
      )
    )
      continue
    const { reminded, leadTold } = noResultState(draft.team, agent.id)
    if (!reminded)
      draft.message(agent.id, "reminder", { taskId: agent.taskId, text: chat ? CHAT_REMINDER_TEXT : REMINDER_TEXT })
    else if (!leadTold)
      draft.message("lead", "no-result", {
        agentId: agent.id,
        taskId: agent.taskId,
        text: chat ? CHAT_NO_RESULT_TEXT : NO_RESULT_TEXT,
      })
  }
  return draft.events
}
