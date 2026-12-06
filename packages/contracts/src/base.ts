/**
 * Commands, events and the values they carry. Every input is decoded strictly, so an
 * unknown field (such as a made-up `agentId` or `approved`) is rejected, never ignored.
 */
import * as Schema from "effect/Schema"
import { Capabilities } from "./capabilities.ts"
import { ApprovalKind, Id, Provider, RequestId, Role, TaskId, Text } from "./primitives.ts"

export * from "./primitives.ts"

export const TaskContract = Schema.Struct({
  taskId: TaskId,
  goal: Text,
  scope: Schema.Array(Text),
  doneWhen: Text,
  provider: Provider,
})
export type TaskContract = typeof TaskContract.Type

export const Plan = Schema.Struct({
  tasks: Schema.Array(TaskContract).check(Schema.isMinLength(1)),
  reviewer: Schema.NullOr(Provider),
})
export type Plan = typeof Plan.Type

/** Commands an agent may send through its MCP tools. Identity is never a parameter. */
export const AgentCommand = Schema.Union([
  Schema.TaggedStruct("ProposePlan", { plan: Plan }),
  Schema.TaggedStruct("AssignTask", { taskId: TaskId }),
  Schema.TaggedStruct("AnswerQuestion", { questionId: Id, text: Text }),
  Schema.TaggedStruct("AskUser", { questionId: Id, text: Text }),
  Schema.TaggedStruct("StartReview", {}),
  Schema.TaggedStruct("AskLead", { text: Text }),
  Schema.TaggedStruct("SubmitResult", { summary: Text }),
  Schema.TaggedStruct("SubmitReview", { verdict: Schema.Literals(["no-issues", "issues"]), summary: Text }),
])
export type AgentCommand = typeof AgentCommand.Type

/**
 * What an agent asks to do, as shown to the user (M3). The text comes from the agent and is
 * saved, so C3Code removes the agent's credential from it first. Long values are cut.
 */
const Detail = Schema.NullOr(Schema.String.check(Schema.isMaxLength(4000)))
export const ApprovalRequest = Schema.Struct({
  kind: ApprovalKind,
  /** The CLI's tool name, such as `Bash` or `Edit`, when it has one. */
  tool: Detail,
  command: Detail,
  cwd: Detail,
  reason: Detail,
  files: Schema.NullOr(Schema.Array(Schema.String.check(Schema.isMaxLength(1000))).check(Schema.isMaxLength(50))),
})
export type ApprovalRequest = typeof ApprovalRequest.Type

/** Commands only the user may send. They have no MCP tools. */
export const UserCommand = Schema.Union([
  Schema.TaggedStruct("CreateTeam", { goal: Text, lead: Provider }),
  Schema.TaggedStruct("DecidePlan", { version: Schema.Int, approve: Schema.Boolean, note: Schema.NullOr(Text) }),
  Schema.TaggedStruct("AnswerUserQuestion", { questionId: Id, text: Text }),
  Schema.TaggedStruct("SendToLead", { text: Text }),
  Schema.TaggedStruct("ResendMessage", { messageId: Id }),
  /** Continues one agent after a failed or interrupted turn. */
  Schema.TaggedStruct("ContinueAgent", { agentId: Id }),
  /** Approves or declines one waiting request, once. There is no "for the session" (M3 plan 3.2). */
  Schema.TaggedStruct("DecideApproval", { approvalId: Id, approve: Schema.Boolean, note: Schema.NullOr(Text) }),
  Schema.TaggedStruct("StopTeam", {}),
  Schema.TaggedStruct("ResumeTeam", {}),
])
export type UserCommand = typeof UserCommand.Type

/** Asks the server to check an agent's processes again. The server decides the result. */
export const RecheckAgent = Schema.TaggedStruct("RecheckAgent", { agentId: Id })

export const UserRequest = Schema.Struct({
  teamId: Id,
  requestId: RequestId,
  command: Schema.Union([UserCommand, RecheckAgent]),
})

export const TurnOutcome = Schema.Literals(["completed", "failed", "interrupted"])
export type TurnOutcome = typeof TurnOutcome.Type

/** Why C3Code stopped a team for safety. Fixed values, so agent text is never saved here. */
export const FaultReason = Schema.Literals([
  "unknown-message",
  "unexpected-turn",
  "mcp-not-connected",
  "wrong-tools",
  "wrong-session",
  "not-ready-in-time",
  /** A request C3Code cannot answer safely, such as one asking the user to type something. */
  "unsupported-request",
  /** The agent ran a command, changed a file, searched the web or started another agent. */
  "forbidden-action",
  /** The agent's own safeguard did not confirm it was loaded (the dsh ask plugin). */
  "safeguard-missing",
])
export type FaultReason = typeof FaultReason.Type

/** Commands that only C3Code itself creates. They are never decoded from outside. */
export type SystemCommand =
  | { readonly _tag: "BeginLaunch"; readonly agentId: string; readonly launchId: string; readonly tokenHash: string }
  | {
      readonly _tag: "RecordProcess"
      readonly agentId: string
      readonly launchId: string
      readonly pid: number
      readonly startTime: string
    }
  | { readonly _tag: "BeginTurn"; readonly agentId: string; readonly launchId: string; readonly turnId: string }
  | {
      readonly _tag: "RecordReady"
      readonly agentId: string
      readonly launchId: string
      readonly sessionId: string
      readonly tools: ReadonlyArray<string>
      /** The MCP version this launch used, as seen by the server. Null means it never connected. */
      readonly mcpVersion: string | null
    }
  | {
      readonly _tag: "TurnStarted"
      readonly agentId: string
      readonly launchId: string
      readonly turnId: string
      readonly providerTurnId: string
    }
  | {
      readonly _tag: "TurnEnded"
      readonly agentId: string
      readonly launchId: string
      readonly turnId: string
      /** Null only if the provider refused to start the turn. */
      readonly providerTurnId: string | null
      readonly outcome: TurnOutcome
    }
  | { readonly _tag: "RecordDenial"; readonly agentId: string; readonly launchId: string }
  /** The agent asks to do something. `key` is the provider's id for the request. */
  | {
      readonly _tag: "RequestApproval"
      readonly agentId: string
      readonly launchId: string
      readonly key: string
      readonly request: ApprovalRequest
    }
  /** The provider reported that an approved action finished. */
  | { readonly _tag: "RecordActionDone"; readonly agentId: string; readonly launchId: string; readonly key: string }
  /** The agent read something without asking, which its CLI allows (M3 plan 0, question 5). */
  | {
      readonly _tag: "RecordUnapproved"
      readonly agentId: string
      readonly launchId: string
      readonly tool: string
      readonly detail: string | null
    }
  | {
      readonly _tag: "RecordWorktree"
      readonly agentId: string
      readonly path: string
      readonly branch: string
      readonly base: string
    }
  | {
      readonly _tag: "RecordScope"
      readonly taskId: string
      readonly changed: ReadonlyArray<string>
      readonly outside: ReadonlyArray<string>
    }
  | {
      readonly _tag: "RecordFault"
      readonly agentId: string
      readonly launchId: string
      readonly reason: FaultReason
    }
  | {
      readonly _tag: "RecordEnd"
      readonly agentId: string
      readonly launchId: string
      /** True only when the check found no running processes. This cannot prove that all exited. */
      readonly confirmed: boolean
      readonly detail: string
    }
  | { readonly _tag: "Recover" }

export type Command = AgentCommand | UserCommand | SystemCommand

export type Actor =
  | { readonly _tag: "User" }
  | { readonly _tag: "System" }
  | { readonly _tag: "Agent"; readonly agentId: string; readonly launchId: string }

export const MessageKind = Schema.Literals([
  "goal",
  "user",
  "plan-approved",
  "plan-rejected",
  "question",
  "answer",
  "result",
  "review",
  "task",
  "review-request",
  "continue",
  /** The user's note on a declined request, for a provider whose reply cannot carry it. */
  "approval-denied",
])

const launch = { agentId: Id, launchId: Schema.String }

/** Stored events. An unknown event or field stops replay (decoding rule 5). */
export const Event = Schema.Union([
  Schema.TaggedStruct("TeamCreated", { goal: Text, lead: Provider }),
  Schema.TaggedStruct("AgentRequested", {
    agentId: Id,
    role: Role,
    provider: Provider,
    taskId: Schema.NullOr(TaskId),
    /** What its adapter declared when it was requested. The rules read these, never the name. */
    capabilities: Capabilities,
  }),
  Schema.TaggedStruct("AgentRelaunchRequested", { agentId: Id }),
  Schema.TaggedStruct("LaunchStarting", { ...launch, tokenHash: Schema.String }),
  Schema.TaggedStruct("LaunchRunning", { ...launch, pid: Schema.Int, startTime: Schema.String }),
  Schema.TaggedStruct("AgentEnded", {
    agentId: Id,
    launchId: Schema.NullOr(Schema.String),
    outcome: Schema.Literals(["stopped", "interrupted", "unknown"]),
    detail: Schema.String,
  }),
  Schema.TaggedStruct("PlanProposed", { version: Schema.Int, plan: Plan }),
  Schema.TaggedStruct("PlanDecided", {
    version: Schema.Int,
    approved: Schema.Boolean,
    note: Schema.NullOr(Text),
  }),
  Schema.TaggedStruct("QuestionAsked", { questionId: Id, agentId: Id, text: Text }),
  Schema.TaggedStruct("QuestionEscalated", { questionId: Id, text: Text }),
  Schema.TaggedStruct("QuestionAnswered", {
    questionId: Id,
    by: Schema.Literals(["lead", "user"]),
    text: Text,
  }),
  Schema.TaggedStruct("ResultSubmitted", { taskId: TaskId, summary: Text }),
  Schema.TaggedStruct("ReviewSubmitted", {
    verdict: Schema.Literals(["no-issues", "issues"]),
    summary: Text,
  }),
  Schema.TaggedStruct("MessageQueued", {
    messageId: Id,
    to: Id,
    kind: MessageKind,
    body: Schema.Unknown,
    /** "unsent" when the recipient has ended: it must not be sent automatically later. */
    delivery: Schema.Literals(["queued", "unsent"]),
  }),
  Schema.TaggedStruct("MessageRequeued", { messageId: Id }),
  Schema.TaggedStruct("MessagesHeld", {
    messageIds: Schema.Array(Id),
    delivery: Schema.Literals(["unsent", "unknown"]),
  }),
  Schema.TaggedStruct("TurnSending", { ...launch, turnId: Schema.String, messageIds: Schema.Array(Id) }),
  Schema.TaggedStruct("LaunchReady", {
    ...launch,
    sessionId: Schema.String,
    mcpVersion: Schema.String,
  }),
  Schema.TaggedStruct("TurnStarted", { ...launch, turnId: Schema.String, providerTurnId: Schema.String }),
  Schema.TaggedStruct("TurnEnded", { ...launch, turnId: Schema.String, outcome: TurnOutcome }),
  Schema.TaggedStruct("AgentContinued", { agentId: Id }),
  Schema.TaggedStruct("ApprovalDenied", { ...launch }),
  Schema.TaggedStruct("ApprovalRequested", {
    ...launch,
    approvalId: Id,
    key: Schema.String,
    turnId: Schema.String,
    request: ApprovalRequest,
  }),
  Schema.TaggedStruct("ApprovalDecided", { approvalId: Id, approve: Schema.Boolean, note: Schema.NullOr(Text) }),
  /**
   * done: an approved action finished. voided: its launch ended before the user answered.
   * uncertain: approved, but its launch ended before it was seen to finish (M3 plan 3.5).
   */
  Schema.TaggedStruct("ApprovalSettled", {
    approvalId: Id,
    state: Schema.Literals(["done", "voided", "uncertain"]),
  }),
  Schema.TaggedStruct("ActionUnapproved", {
    ...launch,
    tool: Schema.String,
    detail: Schema.NullOr(Schema.String),
  }),
  Schema.TaggedStruct("WorktreeCreated", {
    agentId: Id,
    path: Schema.String,
    branch: Schema.String,
    base: Schema.String,
  }),
  Schema.TaggedStruct("ScopeChecked", {
    taskId: TaskId,
    changed: Schema.Array(Schema.String),
    outside: Schema.Array(Schema.String),
  }),
  Schema.TaggedStruct("TeamFaulted", { ...launch, reason: FaultReason }),
  Schema.TaggedStruct("TeamStatusChanged", {
    status: Schema.Literals(["active", "stopping", "stopped", "interrupted"]),
  }),
])
export type Event = typeof Event.Type

export class Rejected extends Schema.TaggedError<Rejected, { readonly brand: unique symbol }>()("Rejected", {
  reason: Schema.String,
}) {}

/**
 * Side effects that a commit asks for. They are saved in the outbox in the same transaction
 * as the events, and carried out afterwards; each result comes back as a system command.
 * One that was started but has no result when the server ends is never repeated: the
 * state it left (a launch "starting", a turn "sending") is shown as uncertain to the user.
 */
export const Intent = Schema.Union([
  /** Start the agent's process. */
  Schema.TaggedStruct("StartLaunch", { agentId: Id }),
  /** Send the agent its queued messages as one turn. */
  Schema.TaggedStruct("SendTurn", { agentId: Id, launchId: Schema.String }),
  /** Write the user's saved decision to the agent that asked. */
  Schema.TaggedStruct("AnswerApproval", { approvalId: Id }),
  /** Withdraw unanswered requests, close the agent, and check that its processes ended. */
  Schema.TaggedStruct("StopLaunch", { agentId: Id, launchId: Schema.String, pid: Schema.NullOr(Schema.Int) }),
  /** List the files a task changed and those outside its scope. */
  Schema.TaggedStruct("CheckScope", { taskId: TaskId }),
])
export type Intent = typeof Intent.Type
