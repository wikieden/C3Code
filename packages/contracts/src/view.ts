/**
 * The team as clients see it: the projection that `evolve` builds from the events. The
 * server's rules use the same types, so the wire shape and the rules cannot drift apart.
 * Snapshots carry no raw tool output (c3code-approach 3.2, the wire budget).
 */
import * as Schema from "effect/Schema"
import { Capabilities } from "./capabilities.ts"
import { ApprovalRequest, FaultReason, MessageKind, Plan, Provider, Role, TaskId } from "./base.ts"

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
])
export type ProcessStatus = typeof ProcessStatus.Type

export const AgentView = Schema.Struct({
  id: Schema.String,
  role: Role,
  provider: Provider,
  taskId: Schema.NullOr(Schema.String),
  process: ProcessStatus,
  launchId: Schema.NullOr(Schema.String),
  pid: Schema.NullOr(Schema.Int),
  startTime: Schema.NullOr(Schema.String),
  /** True once its MCP connection and exact tool list have been checked. */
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
  delivery: Schema.Literals(["queued", "sending", "delivered", "unsent", "unknown"]),
  turnId: Schema.NullOr(Schema.String),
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
})
export type Approval = typeof ApprovalView.Type

const VersionedPlan = Schema.Struct({ version: Schema.Int, plan: Plan })

export const TeamView = Schema.Struct({
  exists: Schema.Boolean,
  goal: Schema.String,
  status: Schema.Literals(["active", "stopping", "stopped", "interrupted"]),
  planVersion: Schema.Int,
  pending: Schema.NullOr(VersionedPlan),
  approved: Schema.NullOr(VersionedPlan),
  agents: Schema.Record(Schema.String, AgentView),
  questions: Schema.Array(QuestionView),
  results: Schema.Record(TaskId, Schema.String),
  review: Schema.NullOr(Schema.Struct({ verdict: Schema.String, summary: Schema.String })),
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
})
export type Team = typeof TeamView.Type
