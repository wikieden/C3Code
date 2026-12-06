/**
 * What each adapter declares about its agent (c3code-approach 3.2: every lane declares its
 * capabilities and `gate_strength`). The orchestration reads only these fields and never
 * branches on the provider's name. Anything not declared is shown as unavailable (M7).
 */
import * as Schema from "effect/Schema"
import { ApprovalKind, Provider, Role } from "./primitives.ts"

/**
 * How much of an agent's actions C3Code can hold back for approval.
 *   full         the CLI asks C3Code before each command or file change it is set to ask about
 *   cooperative  the agent decides itself what to ask about (ACP); changes made without asking
 *                are found afterwards by comparing the worktree
 *   containment  only the worktree fence holds (a terminal lane; not in v0.1)
 */
export const GateStrength = Schema.Literals(["full", "cooperative", "containment"])
export type GateStrength = typeof GateStrength.Type

export const Capabilities = Schema.Struct({
  /**
   * Whether a relaunch after a stop or restart resumes the agent's earlier session. When
   * false, the relaunch starts a new session whose first message carries the team's state
   * (M1 report 10.3, item 1), and the reply-repeat records are kept per launch.
   */
  resumesSession: Schema.Boolean,
  /** v0.1 queues every message for the next turn, so no adapter sends one during a turn. */
  midTurnMessages: Schema.Literals(["unused", "unsupported"]),
  /** What the agent asks the user about. */
  approvalKinds: Schema.Array(ApprovalKind),
  /** Whether the reply to a declined request carries the user's note; otherwise it is the next message. */
  denyNoteInReply: Schema.Boolean,
  gateStrength: GateStrength,
  /** The roles this agent may have. dsh is a worker only (v0.1 decision 4). */
  roles: Schema.Array(Role),
})
export type Capabilities = typeof Capabilities.Type

export const ProviderInfo = Schema.Struct({
  provider: Provider,
  capabilities: Capabilities,
  /** False when no program is configured for it on this server. */
  available: Schema.Boolean,
})
export type ProviderInfo = typeof ProviderInfo.Type
