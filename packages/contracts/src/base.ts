/**
 * Commands, events and the values they carry. Every input is decoded strictly, so an
 * unknown field (such as a made-up `agentId` or `approved`) is rejected, never ignored.
 */
import * as Schema from "effect/Schema"
import { AgentActivity, type HookFact, HookSetup, ProgramStatus, TerminalAccess } from "./activity.ts"
import { Capabilities } from "./capabilities.ts"
import {
  ApprovalKind,
  BranchName,
  CommitId,
  CommitMessage,
  Id,
  Provider,
  RepoPath,
  RequestId,
  Role,
  TaskId,
  Text,
} from "./primitives.ts"

export * from "./primitives.ts"

/** What a lead is told about a task's scope, in chat (the tool's schema) and in a terminal (prompts.ts). */
export const SCOPE_DESCRIPTION =
  'The files or folders the task may change, as paths from the repository\'s root, one per entry, for example ["README.md", "src/api"]. A folder covers everything in it. Only paths: no patterns, notes or sentences (say those in the goal). [] if the task changes no files.'

export const TaskContract = Schema.Struct({
  taskId: TaskId,
  goal: Text,
  scope: Schema.Array(Text).annotate({ description: SCOPE_DESCRIPTION }),
  doneWhen: Text,
  provider: Provider,
})
export type TaskContract = typeof TaskContract.Type

export const Plan = Schema.Struct({
  tasks: Schema.Array(TaskContract).check(Schema.isMinLength(1)),
  reviewer: Schema.NullOr(Provider),
})
export type Plan = typeof Plan.Type

/**
 * M6: what C3Code tells the user before a plan is approved. The user must acknowledge
 * each kind that applies (ui-design 3.2 step 2).
 *   uncommitted-changes  the checkout has changes the agents will not see
 *   overlapping-scopes   two tasks' scopes overlap
 *   replaced-config      a filter, merge or diff driver, or fsmonitor that C3Code's own git replaces
 *   lfs                  Git LFS files appear as pointer files in the worktrees
 *   submodules, sparse-checkout, shallow-clone   not set up in the worktrees
 *   unsigned-commits     the user signs commits; C3Code's commits are not signed
 */
export const GitWarningKind = Schema.Literals([
  "uncommitted-changes",
  "overlapping-scopes",
  "replaced-config",
  "lfs",
  "submodules",
  "sparse-checkout",
  "shallow-clone",
  "unsigned-commits",
])
export type GitWarningKind = typeof GitWarningKind.Type
export const GitWarning = Schema.Struct({ kind: GitWarningKind, detail: Schema.String })
export type GitWarning = typeof GitWarning.Type

/**
 * Changes an agent that decides itself what to ask about (`cooperative`) made without a
 * matching approval: the ACP exit check (v0.1-plan 5.2 step 6). `commands` are the commands
 * the user approved for that agent, which may have made some of these changes.
 */
export const Unapproved = Schema.Struct({
  files: Schema.Array(RepoPath),
  tools: Schema.Array(Schema.Struct({ tool: Schema.String, detail: Schema.NullOr(Schema.String) })),
  commands: Schema.Array(Schema.String),
})
export type Unapproved = typeof Unapproved.Type

/** One task in the merged result: the commit merged, and the merge commit it gave. */
export const MergeEntry = Schema.Struct({ taskId: TaskId, commit: CommitId, result: CommitId })
export type MergeEntry = typeof MergeEntry.Type

export const GitOperation = Schema.Literals(["record", "merge", "review", "save"])
export type GitOperation = typeof GitOperation.Type

/**
 * O5-2: a reviewer's comment on one file, and a line in it if it names one. When the lead sends
 * a task back, its worker gets the comments on files in its scope.
 */
export const ReviewComment = Schema.Struct({
  path: RepoPath.check(Schema.isMinLength(1)),
  line: Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
  text: Text,
})
export type ReviewComment = typeof ReviewComment.Type
export const ReviewComments = Schema.Array(ReviewComment).check(Schema.isMaxLength(50))

/**
 * O3: how a launch runs. "chat": a bridge process C3Code talks to in JSON lines (A5).
 * "terminal": the agent's own CLI in a terminal held by ptyd, which can outlive the server.
 */
export const AgentRuntimeKind = Schema.Literals(["chat", "terminal"])
export type AgentRuntimeKind = typeof AgentRuntimeKind.Type

/** O5-3: the plan's agents the user chose to run in a terminal: these tasks' workers, and the reviewer. */
export const InTerminal = Schema.Struct({ tasks: Schema.Array(TaskId), reviewer: Schema.Boolean })
export type InTerminal = typeof InTerminal.Type

/** Commands an agent may send through its MCP tools. Identity is never a parameter. */
export const AgentCommand = Schema.Union([
  Schema.TaggedStruct("ProposePlan", { plan: Plan }),
  Schema.TaggedStruct("AssignTask", { taskId: TaskId }),
  Schema.TaggedStruct("AnswerQuestion", { questionId: Id, text: Text }),
  Schema.TaggedStruct("AskUser", { questionId: Id, text: Text }),
  Schema.TaggedStruct("StartReview", {}),
  Schema.TaggedStruct("AskLead", { text: Text }),
  Schema.TaggedStruct("SubmitResult", { summary: Text }),
  Schema.TaggedStruct("SubmitReview", {
    verdict: Schema.Literals(["no-issues", "issues"]),
    summary: Text,
    /** O5-2: absent from earlier calls. */
    comments: Schema.optionalKey(ReviewComments),
  }),
  /** O5-2, worker: tell the lead how far it is. Only recorded: it starts no turn for the lead. */
  Schema.TaggedStruct("ReportProgress", { text: Text }),
  /** M6, lead: send a delivered task back to its worker, with what to change. At most 2 per team. */
  Schema.TaggedStruct("RequestRework", { taskId: TaskId, note: Text }),
  /** M6, lead: propose how to resolve the current merge conflict. Nothing runs until the user agrees. */
  Schema.TaggedStruct("ProposeResolution", { text: Text }),
])
export type AgentCommand = typeof AgentCommand.Type

/**
 * What an agent asks to do, as shown to the user (M3). The text comes from the agent and is
 * saved, so C3Code removes the agent's credential from it first. Long values are cut.
 */
/** A request's texts are cut at this length. */
export const REQUEST_TEXT_MAX = 4000
/** Longest piece of an agent's words that is kept. C3Code cuts a longer one, and says so in it. */
export const SAID_MAX = 20_000
const SaidText = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(SAID_MAX))
const Detail = Schema.NullOr(Schema.String.check(Schema.isMaxLength(REQUEST_TEXT_MAX)))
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

/**
 * O6: how an agent in a terminal asks, through its CLI's hook; absent for an agent in chat.
 *   Question  its CLI asks for permission. `open`: the same question is in its terminal now, and
 *             the first answer counts. Otherwise the CLI waits for C3Code, and asks in the
 *             terminal only when C3Code gives no answer.
 *   Guarded   a command on the user's list (`entry`), which waits for approval in every mode
 */
export const TerminalAsk = Schema.Union([
  Schema.TaggedStruct("Question", { open: Schema.Boolean }),
  Schema.TaggedStruct("Guarded", { entry: Schema.String }),
])
export type TerminalAsk = typeof TerminalAsk.Type

/** Commands only the user may send. They have no MCP tools. */
export const UserCommand = Schema.Union([
  /** `leadRuntime` (O5-3): absent means "chat". "terminal" only for a provider that can run in one here. */
  Schema.TaggedStruct("CreateTeam", {
    goal: Text,
    lead: Provider,
    leadRuntime: Schema.optionalKey(AgentRuntimeKind),
    /**
     * v0.1.2: starts from a direct task's changes instead of the checkout's HEAD: `commit` is the
     * snapshot the user looked at. That task stays as it is.
     */
    from: Schema.optionalKey(Schema.Struct({ team: Id, commit: CommitId })),
  }),
  /**
   * v0.1.2: a direct task: the user works with one agent, with no lead, plan or review. The agent
   * starts at once, in a worktree of the checkout's HEAD. `runtime`: absent means "chat".
   */
  Schema.TaggedStruct("StartDirect", {
    task: Text,
    provider: Provider,
    runtime: Schema.optionalKey(AgentRuntimeKind),
  }),
  /**
   * `acknowledged`: every kind of warning shown for this version (M6). Needed only when there are some.
   * `providers` (M7): another agent for some tasks, by task id. Only when approving; each
   * must be able to work. The plan the team works to is the one with these agents.
   */
  Schema.TaggedStruct("DecidePlan", {
    version: Schema.Int,
    approve: Schema.Boolean,
    note: Schema.NullOr(Text),
    acknowledged: Schema.optionalKey(Schema.Array(GitWarningKind)),
    providers: Schema.optionalKey(Schema.Record(TaskId, Provider)),
    /** O5-3: which of the plan's agents run in a terminal. Only when approving; absent means none. */
    inTerminal: Schema.optionalKey(InTerminal),
  }),
  Schema.TaggedStruct("AnswerUserQuestion", { questionId: Id, text: Text }),
  Schema.TaggedStruct("SendToLead", { text: Text }),
  /**
   * M7: a message straight to a worker or the reviewer. The lead gets the same text, marked as sent
   * to that agent. In a direct task: the next message to its agent.
   */
  Schema.TaggedStruct("SendToAgent", { agentId: Id, text: Text }),
  Schema.TaggedStruct("ResendMessage", { messageId: Id }),
  /** M7: change a message of the user's that has not started to be sent (queued or unsent). */
  Schema.TaggedStruct("EditQueuedMessage", { messageId: Id, text: Text }),
  /** M7: take back a message of the user's that has not started to be sent (queued or unsent). */
  Schema.TaggedStruct("DeleteQueuedMessage", { messageId: Id }),
  /**
   * M7: stop one worker or the reviewer, as StopTeam does for all. The team stays active:
   * the user then continues it (ResumeTeam), changes the plan through the lead, or stops the team.
   */
  Schema.TaggedStruct("StopAgent", { agentId: Id }),
  /** Continues one agent after a failed or interrupted turn. */
  Schema.TaggedStruct("ContinueAgent", { agentId: Id }),
  /**
   * O4: the user looked at a terminal agent and says it is at an empty prompt. Typing the
   * next message is then allowed. A turn still open ends as interrupted.
   */
  Schema.TaggedStruct("MarkIdle", { agentId: Id, launchId: Schema.String }),
  /** Approves or declines one waiting request, once. There is no "for the session" (M3 plan 3.2). */
  Schema.TaggedStruct("DecideApproval", { approvalId: Id, approve: Schema.Boolean, note: Schema.NullOr(Text) }),
  /** O6: the user answers a terminal agent's question in its terminal instead. Not for a guarded command. */
  Schema.TaggedStruct("AnswerInTerminal", { approvalId: Id }),
  Schema.TaggedStruct("StopTeam", {}),
  Schema.TaggedStruct("ResumeTeam", {}),
  /** M6: merge a task although it changed files outside its scope. */
  Schema.TaggedStruct("AcceptOutOfScope", { taskId: TaskId }),
  /** M6: merge a task although its agent changed files without a matching approval. */
  Schema.TaggedStruct("ConfirmUnapproved", { taskId: TaskId }),
  /** M6: send a delivered task back to its worker. At most 2 per team. */
  Schema.TaggedStruct("ReworkTask", { taskId: TaskId, note: Text }),
  /**
   * M6: how to carry out the lead's proposal for the current conflict. "agent": the task's
   * worker resolves it on the merged result (counts as a rework). "user": C3Code opens a
   * worktree for the user to resolve it in, then the user sends MarkResolved.
   */
  Schema.TaggedStruct("ResolveConflict", { by: Schema.Literals(["agent", "user"]) }),
  Schema.TaggedStruct("MarkResolved", {}),
  /** M6: after a check before merging or saving failed. `rerecord` records the changed worktrees again. */
  Schema.TaggedStruct("RetryGitStep", { rerecord: Schema.Boolean }),
  /**
   * M6: save the merged result to a new local branch. `newFiles` must be the list C3Code showed.
   * In a direct task: its latest snapshot. Saving to the branch it was last saved to adds a commit
   * to that branch, unless something else moved it or it is checked out. `message` is the new
   * commit's, only in a direct task; absent means the task's first line.
   */
  Schema.TaggedStruct("SaveResult", {
    branch: BranchName,
    newFiles: Schema.Array(RepoPath),
    message: Schema.optionalKey(CommitMessage),
  }),
  /** R3: decide about a step whose result is unknown or that kept failing (an effect in the team view). */
  Schema.TaggedStruct("SettleEffect", { effectId: Schema.Int, choice: Schema.Literals(["redo", "done", "abandon"]) }),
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
  | {
      readonly _tag: "BeginLaunch"
      readonly agentId: string
      readonly launchId: string
      readonly tokenHash: string
      /** O3: absent means "chat". */
      readonly runtime?: AgentRuntimeKind | undefined
      /** O4: whether its CLI's hooks were installed; terminal launches only. */
      readonly hooks?: HookSetup | undefined
      /** The mode its CLI starts in; terminal launches only. */
      readonly access?: TerminalAccess | undefined
    }
  /** O4: a terminal agent's CLI called C3Code's hook. */
  | {
      readonly _tag: "RecordHook"
      readonly agentId: string
      readonly launchId: string
      readonly at: string
      readonly fact: HookFact
      /** O6: the action a finished tool call was, to find the request about it. */
      readonly action?: Pick<ApprovalRequest, "tool" | "command" | "files"> | undefined
    }
  /** O5-2: a terminal agent ran `c3code check`; its unread messages are shown and marked read. */
  | { readonly _tag: "CheckMail"; readonly agentId: string; readonly launchId: string }
  /** O4: keys went to a terminal agent's program, so its input box may hold text. */
  | { readonly _tag: "RecordDraft"; readonly agentId: string; readonly launchId: string }
  /** O4: the program's own status report (OSC 7501) changed. */
  | {
      readonly _tag: "RecordProgramStatus"
      readonly agentId: string
      readonly launchId: string
      readonly status: ProgramStatus
    }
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
      /** O6: only for an agent in a terminal. */
      readonly ask?: TerminalAsk | undefined
    }
  /** O6: nothing waits for the answer to this request any more: its hook ended, or the user answered in the terminal. */
  | { readonly _tag: "WithdrawApproval"; readonly agentId: string; readonly launchId: string; readonly key: string }
  /** The provider reported that an approved action finished. */
  | { readonly _tag: "RecordActionDone"; readonly agentId: string; readonly launchId: string; readonly key: string }
  /** v0.1.2: the agent finished saying something, in the turn it has now. */
  | { readonly _tag: "RecordSaid"; readonly agentId: string; readonly launchId: string; readonly text: string }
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
      /** M5's scope check. M6 teams record a delivery with RecordTask instead. */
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
  /** The agent worked for `limitMs` without a break, so C3Code stops it and asks the user. */
  | {
      readonly _tag: "StopAtWorkLimit"
      readonly agentId: string
      readonly launchId: string
      /** The turn that was counted; null for work the user gave a terminal agent directly. */
      readonly turnId: string | null
      readonly limitMs: number
    }
  | {
      readonly _tag: "RecordEnd"
      readonly agentId: string
      readonly launchId: string
      /** True only when the check found no running processes. This cannot prove that all exited. */
      readonly confirmed: boolean
      readonly detail: string
    }
  | {
      readonly _tag: "Recover"
      /**
       * O3: launches the server found still running after the restart (terminal launches,
       * whose terminals ptyd holds). They are kept as they are; every other launch ended.
       */
      readonly kept?: ReadonlyArray<string> | undefined
    }
  // ---- M6: the Git layer -------------------------------------------------------------
  | {
      readonly _tag: "RecordInspection"
      readonly version: number
      readonly head: string | null
      /** Why the repository cannot be used, such as a bare repository or one with no commits. */
      readonly refused: string | null
      readonly warnings: ReadonlyArray<GitWarning>
      readonly configHash: string | null
    }
  | { readonly _tag: "RecordStartupFiles"; readonly agentId: string; readonly files: ReadonlyArray<string> }
  | {
      readonly _tag: "RecordTask"
      readonly taskId: string
      readonly attempt: number
      readonly commit: string
      readonly changed: ReadonlyArray<string>
      readonly outside: ReadonlyArray<string>
      readonly unapproved: Unapproved | null
      readonly ignoredHash: string
      readonly ignoredComplete: boolean
      readonly markers: ReadonlyArray<string>
    }
  /** v0.1.2: a direct task's worktree after a turn. `attempt` counts what asked for a snapshot. */
  | {
      readonly _tag: "RecordSnapshot"
      readonly attempt: number
      readonly commit: string
      readonly changed: ReadonlyArray<string>
      readonly unapproved: Unapproved | null
      readonly newFiles: ReadonlyArray<string>
      readonly newFilesComplete: boolean
    }
  | {
      readonly _tag: "RecordMerge"
      readonly entries: ReadonlyArray<MergeEntry>
      readonly commit: string
      readonly newFiles: ReadonlyArray<string>
      readonly newFilesComplete: boolean
    }
  | {
      readonly _tag: "RecordConflict"
      readonly entries: ReadonlyArray<MergeEntry>
      readonly at: string
      readonly taskId: string
      readonly files: ReadonlyArray<string>
    }
  | {
      readonly _tag: "RecordGitBlocked"
      readonly operation: GitOperation
      readonly reason: string
      readonly tasks: ReadonlyArray<string>
    }
  | { readonly _tag: "RecordReworkPrepared"; readonly taskId: string; readonly attempt: number }
  | { readonly _tag: "RecordReviewWorktree"; readonly commit: string; readonly path: string }
  | { readonly _tag: "RecordReviewCheck"; readonly commit: string; readonly changed: ReadonlyArray<string> }
  | { readonly _tag: "RecordConflictWorktree"; readonly at: string; readonly path: string }
  | {
      readonly _tag: "RecordResolution"
      readonly request: number
      readonly commit: string | null
      readonly markers: ReadonlyArray<string>
    }
  | {
      readonly _tag: "RecordSave"
      readonly request: number
      readonly branch: string
      readonly commit: string
      /** The user's current branch moved since the team started (it may be the user's own commit). */
      readonly moved: boolean
    }
  | {
      readonly _tag: "RecordSaveFailed"
      readonly request: number
      readonly reason: string
      readonly uncertain: boolean
      /** Direct task: the files are not those of the snapshot, so another one is taken. */
      readonly again?: true | undefined
      /** Direct task: the repository's config and hooks as they are now. Saving again accepts them. */
      readonly configHash?: string | undefined
    }
  /** Checkpoint budget: part of a task's checkpoint was skipped (see the CheckpointSkipped event). */
  | {
      readonly _tag: "RecordCheckpointSkipped"
      readonly taskId: string
      readonly attempt: number
      readonly stage: "record" | "recheck"
      readonly reason: "too-many" | "over-budget"
    }
  /** R2, R3: an outbox intent needs the user; `effectId` is its outbox id. */
  | {
      readonly _tag: "RecordEffect"
      readonly effectId: number
      readonly intent: Intent
      readonly state: "failed" | "uncertain"
      readonly detail: string | null
      readonly attempts: number
    }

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
  /** M6, to the lead: merging a task found a conflict. */
  "conflict",
  /** M8, to the lead: the user sent a task back to its worker (with the note), so the lead knows why. */
  "rework",
  /** O5, to a worker in a terminal: it ended a turn without a result or a question. Sent once per task. */
  "reminder",
  /** O5, to the lead: that worker ended a turn again without a result, after the reminder. */
  "no-result",
  /** O5-2, to the lead: a worker's progress note. Only recorded (RECORD_ONLY). */
  "progress",
])

/**
 * O5-2: messages that are only recorded. They never start a turn or a reminder on their own;
 * they go with the next message that needs acting on (Orca's heartbeats took most of the
 * coordinator's turns, #26767).
 */
export const RECORD_ONLY: ReadonlyArray<typeof MessageKind.Type> = ["progress"]
export const isRecordOnly = (kind: typeof MessageKind.Type): boolean => RECORD_ONLY.includes(kind)

/**
 * Side effects that a commit asks for. They are saved in the outbox in the same transaction
 * as the events, and carried out afterwards; each result comes back as a system command.
 * After a restart (ARCHITECTURE-PLAN 2.1 rules 2 and 3): one bound to an agent's launch is
 * retired, never replayed, because the restart ended every launch; the state it left (a
 * launch "starting", a turn "sending") is what the user acts on. A Git step that was started
 * reads the repository again and is done again. Any other that was started has an unknown
 * result and waits for the user (an effect, below).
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
  /**
   * Record a delivered task's worktree, or a direct task's after a turn, as a commit, list the files it changed, those outside
   * its scope and (for a `cooperative` agent) those without a matching approval.
   */
  Schema.TaggedStruct("CheckScope", { taskId: TaskId }),
  // ---- M6: the Git layer. Each changes only C3Code's own worktrees and refs, so after a
  // crash one that was started is checked and done again (decision 9), except SaveBranch.
  /** Read the repository before the plan is approved: HEAD, warnings, config. */
  Schema.TaggedStruct("InspectRepo", { version: Schema.Int }),
  /** End a worker or reviewer that has done its work, and check that its processes ended. */
  Schema.TaggedStruct("FinishLaunch", { agentId: Id, launchId: Schema.String }),
  /** Merge every task that is ready, after checking processes and files again. */
  Schema.TaggedStruct("MergeTasks", {}),
  /** Put a worker's worktree on the merged result with the conflict, before it resolves it. */
  Schema.TaggedStruct("PrepareRework", { taskId: TaskId }),
  /** A worktree for the user to resolve the conflict in. */
  Schema.TaggedStruct("PrepareConflict", {}),
  /** Record the user's resolution of the conflict. */
  Schema.TaggedStruct("RecordResolution", { request: Schema.Int }),
  /** A worktree of the merged result for the reviewer. */
  Schema.TaggedStruct("PrepareReview", { commit: CommitId }),
  /** After the review: check that the review worktree did not change. */
  Schema.TaggedStruct("CheckReview", { commit: CommitId }),
  /** Save the merged result to a new local branch, after checking processes and files again. */
  Schema.TaggedStruct("SaveBranch", { request: Schema.Int }),
])
export type Intent = typeof Intent.Type

/** R2, R3: what the user decides about a step whose result is unknown or that kept failing. */
export const EffectChoice = Schema.Literals(["redo", "done", "abandon"])
export type EffectChoice = typeof EffectChoice.Type

const launch = { agentId: Id, launchId: Schema.String }

export const StartedFrom = Schema.Struct({ team: Id, commit: CommitId, base: CommitId })

/** Stored events. An unknown event or field stops replay (decoding rule 5). */
export const Event = Schema.Union([
  Schema.TaggedStruct("TeamCreated", {
    goal: Text,
    /** In a direct task: its one agent. */
    lead: Provider,
    leadRuntime: Schema.optionalKey(AgentRuntimeKind),
    /** v0.1.2: absent means a team with a lead. */
    mode: Schema.optionalKey(Schema.Literal("direct")),
    /** v0.1.2: the direct task's snapshot this team starts from, and the commit that task started from. */
    from: Schema.optionalKey(StartedFrom),
  }),
  Schema.TaggedStruct("AgentRequested", {
    agentId: Id,
    role: Role,
    provider: Provider,
    taskId: Schema.NullOr(TaskId),
    /** What its adapter declared when it was requested. The rules read these, never the name. */
    capabilities: Capabilities,
    /** O5-3: how the user chose it to run. Absent in events saved before, which were all chat. */
    runtime: Schema.optionalKey(AgentRuntimeKind),
  }),
  Schema.TaggedStruct("AgentRelaunchRequested", { agentId: Id }),
  Schema.TaggedStruct("LaunchStarting", {
    ...launch,
    tokenHash: Schema.String,
    /** O3: absent in events saved before it, which were all "chat". */
    runtime: Schema.optionalKey(AgentRuntimeKind),
    /** O4: terminal launches since O4. */
    hooks: Schema.optionalKey(HookSetup),
    /** Terminal launches since auto mode. */
    access: Schema.optionalKey(TerminalAccess),
  }),
  /** O4: a terminal agent's state changed, with who said so. Calls that change nothing are not saved. */
  Schema.TaggedStruct("ActivityObserved", { ...launch, activity: AgentActivity }),
  /** O4: its input box may hold text the user typed (true), or is empty again (false). */
  Schema.TaggedStruct("DraftObserved", { ...launch, draft: Schema.Boolean }),
  /** O4: the program's own status report changed. Shown, never acted on. */
  Schema.TaggedStruct("ProgramStatusObserved", { ...launch, status: ProgramStatus }),
  Schema.TaggedStruct("LaunchRunning", { ...launch, pid: Schema.Int, startTime: Schema.String }),
  Schema.TaggedStruct("AgentEnded", {
    agentId: Id,
    launchId: Schema.NullOr(Schema.String),
    /** finished (M6): a worker or reviewer that had done its work was ended, and no processes were found. */
    outcome: Schema.Literals(["stopped", "interrupted", "unknown", "finished"]),
    detail: Schema.String,
  }),
  Schema.TaggedStruct("PlanProposed", { version: Schema.Int, plan: Plan }),
  Schema.TaggedStruct("PlanDecided", {
    version: Schema.Int,
    approved: Schema.Boolean,
    note: Schema.NullOr(Text),
    /** M7: the user chose another agent for these tasks when approving. */
    providers: Schema.optionalKey(Schema.Record(TaskId, Provider)),
    inTerminal: Schema.optionalKey(InTerminal),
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
    comments: Schema.optionalKey(ReviewComments),
  }),
  Schema.TaggedStruct("MessageQueued", {
    messageId: Id,
    to: Id,
    kind: MessageKind,
    body: Schema.Unknown,
    /** "unsent" when the recipient has ended: it must not be sent automatically later. */
    delivery: Schema.Literals(["queued", "unsent"]),
    /**
     * O5-2: set on every message queued since the mailbox. Messages queued before it were
     * typed in full, so they count as read, and replaying their events must say so too.
     */
    unread: Schema.optionalKey(Schema.Literal(true)),
  }),
  Schema.TaggedStruct("MessageRequeued", { messageId: Id }),
  /** M7: the user changed a message before it started to be sent. */
  Schema.TaggedStruct("MessageEdited", { messageId: Id, body: Schema.Unknown }),
  /** O5-2: the agent was shown these messages' text: by `c3code check`, or on its first command line. */
  Schema.TaggedStruct("MessagesRead", { agentId: Id, messageIds: Schema.Array(Id) }),
  /** M7: the user took a message back before it started to be sent. It stays in the record as deleted. */
  Schema.TaggedStruct("MessageDeleted", { messageId: Id }),
  /** M7: the user stopped this agent alone. Its launch is stopped like a team's. */
  Schema.TaggedStruct("AgentStopRequested", { agentId: Id }),
  /** It worked for `limitMs` without a break (ui-design 4.3). Its launch is stopped, and the user decides. */
  Schema.TaggedStruct("WorkLimitReached", { ...launch, limitMs: Schema.Int }),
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
    /** Empty for an agent in a terminal that works on something the user typed there (O6). */
    turnId: Schema.String,
    request: ApprovalRequest,
    ask: Schema.optionalKey(TerminalAsk),
  }),
  Schema.TaggedStruct("ApprovalDecided", { approvalId: Id, approve: Schema.Boolean, note: Schema.NullOr(Text) }),
  /**
   * done: an approved action finished. voided: it ended without an answer from C3Code: its
   * launch ended first, or (O6) it was answered in the terminal or nothing waited for it any more.
   * uncertain: approved, but its launch or turn ended before it was seen to finish (M3 plan 3.5).
   */
  Schema.TaggedStruct("ApprovalSettled", {
    approvalId: Id,
    state: Schema.Literals(["done", "voided", "uncertain"]),
  }),
  /**
   * v0.1.2: what a chat agent said to the user, one piece at a time: not its thinking, nor what
   * its tools printed. In the log only; the team's state does not hold it.
   */
  Schema.TaggedStruct("AgentSaid", { ...launch, turnId: Schema.String, text: SaidText }),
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
  // ---- M6: the Git layer -------------------------------------------------------------
  /** The team works in a git repository: worktrees, merges and saving apply. */
  Schema.TaggedStruct("GitEnabled", {}),
  Schema.TaggedStruct("RepoInspected", {
    version: Schema.Int,
    head: Schema.NullOr(CommitId),
    refused: Schema.NullOr(Schema.String),
    warnings: Schema.Array(GitWarning),
    configHash: Schema.NullOr(Schema.String),
  }),
  /** Every worktree of the team starts here: the checkout's HEAD when the plan was approved, or the snapshot in `from`. */
  Schema.TaggedStruct("BaseRecorded", { commit: CommitId, configHash: Schema.String }),
  /** Files that were in a worker's worktree when it became ready, made by its tool at startup. */
  Schema.TaggedStruct("StartupFilesRecorded", { agentId: Id, files: Schema.Array(RepoPath) }),
  Schema.TaggedStruct("TaskRecorded", {
    taskId: TaskId,
    attempt: Schema.Int,
    commit: CommitId,
    changed: Schema.Array(RepoPath),
    outside: Schema.Array(RepoPath),
    unapproved: Schema.NullOr(Unapproved),
    ignoredHash: Schema.String,
    ignoredComplete: Schema.Boolean,
    markers: Schema.Array(RepoPath),
  }),
  Schema.TaggedStruct("OutOfScopeAccepted", { taskId: TaskId }),
  Schema.TaggedStruct("UnapprovedConfirmed", { taskId: TaskId }),
  Schema.TaggedStruct("ReworkRequested", {
    taskId: TaskId,
    note: Text,
    by: Schema.Literals(["lead", "user"]),
    /** True when the worker resolves a merge conflict on the merged result. */
    conflict: Schema.Boolean,
  }),
  Schema.TaggedStruct("ReworkPrepared", { taskId: TaskId, attempt: Schema.Int }),
  Schema.TaggedStruct("MergeRecorded", {
    entries: Schema.Array(MergeEntry),
    commit: CommitId,
    newFiles: Schema.Array(RepoPath),
    newFilesComplete: Schema.Boolean,
  }),
  Schema.TaggedStruct("ConflictFound", {
    entries: Schema.Array(MergeEntry),
    at: CommitId,
    taskId: TaskId,
    files: Schema.Array(RepoPath),
    /** The worker's attempt to resolve it was delivered with conflict markers still in `files`. */
    unresolvedIn: Schema.optionalKey(Schema.Int),
  }),
  Schema.TaggedStruct("ResolutionProposed", { text: Text }),
  Schema.TaggedStruct("ResolutionChosen", { by: Schema.Literals(["agent", "user"]) }),
  Schema.TaggedStruct("ConflictWorktreeCreated", { at: CommitId, path: Schema.String }),
  Schema.TaggedStruct("ResolutionSubmitted", { request: Schema.Int }),
  Schema.TaggedStruct("ConflictResolved", { taskId: TaskId, commit: CommitId }),
  Schema.TaggedStruct("ResolutionRejected", { markers: Schema.Array(RepoPath) }),
  Schema.TaggedStruct("GitBlocked", {
    operation: GitOperation,
    reason: Schema.String,
    tasks: Schema.Array(TaskId),
  }),
  Schema.TaggedStruct("GitUnblocked", { rerecord: Schema.Boolean }),
  /** A new review of a changed result: the earlier review no longer applies. */
  Schema.TaggedStruct("ReviewRequested", {}),
  Schema.TaggedStruct("ReviewWorktreeCreated", { commit: CommitId, path: Schema.String }),
  Schema.TaggedStruct("ReviewChecked", { commit: CommitId, changed: Schema.Array(RepoPath) }),
  Schema.TaggedStruct("SaveRequested", {
    request: Schema.Int,
    branch: BranchName,
    newFiles: Schema.Array(RepoPath),
    /** v0.1.2, a direct task: the snapshot to save. */
    from: Schema.optionalKey(CommitId),
    message: Schema.optionalKey(CommitMessage),
  }),
  Schema.TaggedStruct("SaveRecorded", {
    request: Schema.Int,
    branch: BranchName,
    commit: CommitId,
    moved: Schema.Boolean,
  }),
  Schema.TaggedStruct("SaveFailed", {
    request: Schema.Int,
    reason: Schema.String,
    uncertain: Schema.Boolean,
    /** v0.1.2, a direct task: see RecordSaveFailed. */
    again: Schema.optionalKey(Schema.Literal(true)),
    configHash: Schema.optionalKey(Schema.String),
  }),
  /**
   * R2, R3: a step C3Code carries out (an outbox intent) needs the user. "failed": it failed
   * every time it was tried. "uncertain": it was cut short (an error, or the server ended),
   * so it may or may not have happened. Either way it is not repeated by itself.
   */
  Schema.TaggedStruct("EffectHeld", {
    effectId: Schema.Int,
    intent: Intent,
    state: Schema.Literals(["failed", "uncertain"]),
    detail: Schema.NullOr(Schema.String),
    attempts: Schema.Int,
  }),
  /**
   * Checkpoint budget (COMBINED-DESIGN 1.4): a task's ignored files were not fingerprinted,
   * when it was recorded ("record") or checked again before a merge, review or save
   * ("recheck"), because there were too many or reading them took longer than the budget.
   * Those files are not compared. A fact only: the flow goes on, and nothing is retried.
   */
  Schema.TaggedStruct("CheckpointSkipped", {
    taskId: TaskId,
    attempt: Schema.Int,
    stage: Schema.Literals(["record", "recheck"]),
    reason: Schema.Literals(["too-many", "over-budget"]),
  }),
  /** R3: the user's decision. "redo" carries out the same step again, after checking the state again. */
  Schema.TaggedStruct("EffectSettled", { effectId: Schema.Int, choice: EffectChoice }),
])
export type Event = typeof Event.Type

export class Rejected extends Schema.TaggedError<Rejected, { readonly brand: unique symbol }>()("Rejected", {
  reason: Schema.String,
}) {}
