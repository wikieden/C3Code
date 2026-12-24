/**
 * The team as clients see it: the projection that `evolve` builds from the events. The
 * server's rules use the same types, so the wire shape and the rules cannot drift apart.
 * Snapshots carry no raw tool output (c3code-approach 3.2, the wire budget).
 */
import * as Schema from "effect/Schema"
import { AgentActivity, HookSetup, ProgramStatus, TerminalAccess } from "./activity.ts"
import { Capabilities } from "./capabilities.ts"
import {
  AgentRuntimeKind,
  ApprovalRequest,
  TerminalAsk,
  BranchName,
  CommitId,
  CommitMessage,
  FaultReason,
  GitOperation,
  GitWarning,
  InTerminal,
  Intent,
  MergeEntry,
  MessageKind,
  Plan,
  Provider,
  RepoPath,
  ReviewComments,
  Role,
  StartedFrom,
  TaskId,
  Unapproved,
} from "./base.ts"

export const ProcessStatus = Schema.Literals([
  /** saved, but nothing has been started */
  "requested",
  /** saved just before the process is started; its PID is not known yet */
  "starting",
  "running",
  /** processes were found, or could not be checked */
  "unknown",
  /** no running processes were found, work unfinished */
  "interrupted",
  /** no running processes were found after the team was stopped */
  "stopped",
  /** M6: it had done its work (a result or a review), was ended, and no running processes were found */
  "finished",
])
export type ProcessStatus = typeof ProcessStatus.Type

export const AgentView = Schema.Struct({
  id: Schema.String,
  role: Role,
  provider: Provider,
  taskId: Schema.NullOr(Schema.String),
  process: ProcessStatus,
  launchId: Schema.NullOr(Schema.String),
  /** O3: how its current or last launch runs; "chat" before its first launch. */
  runtime: AgentRuntimeKind,
  pid: Schema.NullOr(Schema.Int),
  startTime: Schema.NullOr(Schema.String),
  /**
   * True once its MCP connection and exact tool list have been checked. O3: a terminal
   * launch is ready once its program runs, because its first turn rides on its command line.
   */
  ready: Schema.Boolean,
  /** The provider's session. Cleared on a relaunch when the adapter does not resume sessions. */
  sessionId: Schema.NullOr(Schema.String),
  mcpVersion: Schema.NullOr(Schema.String),
  turn: Schema.NullOr(
    Schema.Struct({
      id: Schema.String,
      phase: Schema.Literals(["sending", "active"]),
      providerTurnId: Schema.NullOr(Schema.String),
    }),
  ),
  /** Set after a turn fails or is interrupted. Nothing more is sent until the user decides. */
  paused: Schema.NullOr(Schema.Literals(["failed", "interrupted"])),
  detail: Schema.String,
  capabilities: Capabilities,
  /** M7: the user, or the work limit, stopped this agent alone; cleared when it is continued. */
  stopRequested: Schema.Boolean,
  /** C3Code stopped it after this long without a break (ms). Absent: never; null: continued since. */
  workLimit: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  /** O4: terminal launches only: whether the CLI's hooks were installed when it started. */
  hooks: Schema.NullOr(HookSetup),
  /**
   * The mode its CLI was last started in, which the config may since have changed. Absent in
   * chat, and for terminal launches before auto mode.
   */
  access: Schema.optionalKey(TerminalAccess),
  /** O4: what its hooks last said. Null until the first call. */
  activity: Schema.NullOr(AgentActivity),
  /** O4: text may be waiting in its input box, so nothing is typed there. */
  draft: Schema.Boolean,
  /** O4: the program's own status report (OSC 7501). */
  programStatus: Schema.NullOr(ProgramStatus),
})
export type Agent = typeof AgentView.Type

export const QuestionView = Schema.Struct({
  id: Schema.String,
  agentId: Schema.String,
  text: Schema.String,
  status: Schema.Literals(["lead", "user", "answered"]),
  escalation: Schema.NullOr(Schema.String),
  answer: Schema.NullOr(Schema.Struct({ by: Schema.Literals(["lead", "user"]), text: Schema.String })),
})
export type Question = typeof QuestionView.Type

export const MessageView = Schema.Struct({
  id: Schema.String,
  to: Schema.String,
  kind: MessageKind,
  body: Schema.Unknown,
  /** deleted (M7): the user took it back before it started to be sent. */
  delivery: Schema.Literals(["queued", "sending", "delivered", "unsent", "unknown", "deleted"]),
  turnId: Schema.NullOr(Schema.String),
  /**
   * O5-2: the agent was shown its text. A terminal agent is typed only a line saying that
   * messages wait, and reads them with `c3code check`; one read is never pointed to again.
   */
  read: Schema.Boolean,
})
export type Message = typeof MessageView.Type

export const ApprovalState = Schema.Literals(["pending", "approved", "denied", "done", "voided", "uncertain"])

export const ApprovalView = Schema.Struct({
  id: Schema.String,
  agentId: Schema.String,
  launchId: Schema.String,
  /** The provider's id for the request. Unique within one launch. */
  key: Schema.String,
  turnId: Schema.String,
  request: ApprovalRequest,
  state: ApprovalState,
  note: Schema.NullOr(Schema.String),
  /** O6: how an agent in a terminal asked. */
  ask: Schema.optionalKey(TerminalAsk),
})
export type Approval = typeof ApprovalView.Type

/** `inTerminal` (O5-3): set on the approved plan when the user chose agents to run in a terminal. */
const VersionedPlan = Schema.Struct({ version: Schema.Int, plan: Plan, inTerminal: Schema.optionalKey(InTerminal) })

/** M6: one task's delivery, as recorded from its worktree. */
export const TaskRecordView = Schema.Struct({
  attempt: Schema.Int,
  /** The worktree's content (tracked and untracked, not ignored), as a commit C3Code made. */
  commit: CommitId,
  /** Files changed since the team's start commit. */
  changed: Schema.Array(RepoPath),
  outside: Schema.Array(RepoPath),
  /** Null for an agent whose CLI asks before every change (`full`). */
  unapproved: Schema.NullOr(Unapproved),
  ignoredHash: Schema.String,
  /** False when there were too many ignored files to compare later: those are not checked. */
  ignoredComplete: Schema.Boolean,
  /** Files still holding conflict markers after a conflict rework. Such a task cannot be merged. */
  markers: Schema.Array(RepoPath),
})

export const TaskGitView = Schema.Struct({
  /** 0, then one more for each rework. In a direct task: one more each time a snapshot is needed. */
  attempt: Schema.Int,
  startupFiles: Schema.Array(RepoPath),
  record: Schema.NullOr(TaskRecordView),
  outsideAccepted: Schema.Boolean,
  unapprovedConfirmed: Schema.Boolean,
  /** "conflict": its worktree is being put on the merged result before the worker resolves the conflict. */
  prepare: Schema.NullOr(Schema.Literal("conflict")),
  /** The merged result the worker resolves a conflict on. */
  conflictBase: Schema.NullOr(CommitId),
  /** The user's resolution of a conflict with this task, merged instead of its record. */
  resolution: Schema.NullOr(CommitId),
})
export type TaskGit = typeof TaskGitView.Type

export const ConflictView = Schema.Struct({
  taskId: TaskId,
  /** The merged result the task could not be merged into. */
  at: CommitId,
  files: Schema.Array(RepoPath),
  /** The worker's attempt that was delivered with conflict markers still in `files`. Absent: just found by merging. */
  unresolvedIn: Schema.optionalKey(Schema.Int),
  proposal: Schema.NullOr(Schema.String),
  by: Schema.NullOr(Schema.Literals(["agent", "user"])),
  /** The worktree the user resolves it in. */
  path: Schema.NullOr(Schema.String),
  /** Each MarkResolved adds one. */
  request: Schema.Int,
  /** Files that still had conflict markers at the last MarkResolved. */
  markers: Schema.Array(RepoPath),
})

export const GitView = Schema.Struct({
  /** The last check of the repository, for the plan version it was made for. */
  inspection: Schema.NullOr(
    Schema.Struct({
      version: Schema.Int,
      head: Schema.NullOr(CommitId),
      refused: Schema.NullOr(Schema.String),
      warnings: Schema.Array(GitWarning),
      configHash: Schema.NullOr(Schema.String),
    }),
  ),
  /** The start commit of every worktree. */
  base: Schema.NullOr(CommitId),
  /** The repository's config, hooks and info folder when the plan was approved. */
  configHash: Schema.NullOr(Schema.String),
  tasks: Schema.Record(TaskId, TaskGitView),
  /** Reworks so far. At most 2 per team. */
  reworks: Schema.Int,
  merge: Schema.Struct({
    entries: Schema.Array(MergeEntry),
    commit: Schema.NullOr(CommitId),
    /** Files the merged result adds. Saving needs the user to confirm exactly this list. */
    newFiles: Schema.Array(RepoPath),
    newFilesComplete: Schema.Boolean,
    conflict: Schema.NullOr(ConflictView),
  }),
  review: Schema.NullOr(
    Schema.Struct({
      commit: CommitId,
      path: Schema.String,
      /** stale: the merged result changed after it. voided: its worktree changed during it. */
      status: Schema.Literals(["ready", "current", "stale", "voided"]),
      changed: Schema.Array(RepoPath),
    }),
  ),
  /** A check before recording, merging, reviewing or saving failed. Nothing more happens until the user decides. */
  blocked: Schema.NullOr(
    Schema.Struct({ operation: GitOperation, reason: Schema.String, tasks: Schema.Array(TaskId) }),
  ),
  save: Schema.NullOr(
    Schema.Struct({
      request: Schema.Int,
      branch: BranchName,
      newFiles: Schema.Array(RepoPath),
      status: Schema.Literals(["requested", "saved", "failed", "uncertain"]),
      commit: Schema.NullOr(CommitId),
      moved: Schema.Boolean,
      detail: Schema.NullOr(Schema.String),
      /** v0.1 results are always unverified (ui-design 3.2 step 8). */
      label: Schema.Literal("unverified"),
      /** v0.1.2, a direct task: the snapshot to save, and the commit message the user gave. */
      from: Schema.optionalKey(CommitId),
      message: Schema.optionalKey(CommitMessage),
    }),
  ),
  /** v0.1.2, a direct task: the last save that was written. The next one adds a commit to it. */
  saved: Schema.optionalKey(Schema.Struct({ branch: BranchName, commit: CommitId, from: CommitId })),
})
export type Git = typeof GitView.Type

export const TeamView = Schema.Struct({
  exists: Schema.Boolean,
  /** v0.1.2: "direct": the user works with one agent. Absent: a team with a lead. */
  mode: Schema.optionalKey(Schema.Literal("direct")),
  /**
   * v0.1.2: this team starts from a direct task's snapshot. Its changes and new files are shown
   * since `base`, where that task started, because saving saves that task's work too.
   */
  from: Schema.optionalKey(StartedFrom),
  goal: Schema.String,
  status: Schema.Literals(["active", "stopping", "stopped", "interrupted"]),
  planVersion: Schema.Int,
  pending: Schema.NullOr(VersionedPlan),
  approved: Schema.NullOr(VersionedPlan),
  agents: Schema.Record(Schema.String, AgentView),
  questions: Schema.Array(QuestionView),
  results: Schema.Record(TaskId, Schema.String),
  review: Schema.NullOr(
    Schema.Struct({ verdict: Schema.String, summary: Schema.String, comments: Schema.optionalKey(ReviewComments) }),
  ),
  messages: Schema.Array(MessageView),
  faults: Schema.Array(Schema.Struct({ agentId: Schema.String, reason: FaultReason })),
  approvals: Schema.Array(ApprovalView),
  /** Things an agent did without asking, because its CLI does not ask for them. */
  unapproved: Schema.Array(
    Schema.Struct({
      agentId: Schema.String,
      launchId: Schema.String,
      tool: Schema.String,
      detail: Schema.NullOr(Schema.String),
    }),
  ),
  worktrees: Schema.Record(
    Schema.String,
    Schema.Struct({ path: Schema.String, branch: Schema.String, base: Schema.String }),
  ),
  /** Files each task changed, and those outside its scope. Listed, not blocked (M3 plan 3.6). */
  scopes: Schema.Record(
    TaskId,
    Schema.Struct({ changed: Schema.Array(Schema.String), outside: Schema.Array(Schema.String) }),
  ),
  /** M6: null when the team has no repository (no worktrees, merging or saving). */
  git: Schema.NullOr(GitView),
  /**
   * R2, R3: steps C3Code carries out that wait for the user: one that failed every time it
   * was tried, or one whose result is unknown. Neither counts as done, so the result cannot
   * be saved or reviewed until the user decides each one.
   */
  effects: Schema.Array(
    Schema.Struct({
      id: Schema.Int,
      intent: Intent,
      state: Schema.Literals(["failed", "uncertain"]),
      detail: Schema.NullOr(Schema.String),
      attempts: Schema.Int,
    }),
  ),
})
export type Team = typeof TeamView.Type
