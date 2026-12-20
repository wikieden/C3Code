/**
 * What each adapter declares about its agent (c3code-approach 3.2: every lane declares its
 * capabilities and `gate_strength`). The orchestration reads only these fields and never
 * branches on the provider's name. Anything not declared is shown as unavailable (M7).
 */
import * as Schema from "effect/Schema"
import { TerminalAccess } from "./activity.ts"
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

/**
 * M7: what the user must be told before an agent starts, beyond its capabilities. Fixed
 * codes; the interface has the words (M7 plan 3.4).
 *   cooperative-gate           it decides itself what to ask about (also follows from gateStrength)
 *   network-not-sandboxed      its sandbox does not limit the network
 *   every-action-asks          every command and every file write needs the user's approval
 *   content-to-deepseek        what it sends goes to DeepSeek
 *   own-subagents-not-managed  its own subagents or delegation cannot be turned off, and C3Code does not manage them
 *   terminal-workers           O3: it can run as its own CLI in a terminal, where C3Code does not hold its commands
 *                              and file changes back as in chat; `TerminalGate` says what it does
 */
export const NoticeId = Schema.Literals([
  "cooperative-gate",
  "network-not-sandboxed",
  "every-action-asks",
  "content-to-deepseek",
  "own-subagents-not-managed",
  "terminal-workers",
])
export type NoticeId = typeof NoticeId.Type

/**
 * M7: why an agent cannot be used, as a fixed code.
 *   not-configured     no program is configured for it on this server
 *   safeguard-missing  a check before starting found a safeguard missing (such as dsh's plugin)
 *   wrong-version      its program's version is not one C3Code supports
 */
export const UnavailableReason = Schema.Literals(["not-configured", "safeguard-missing", "wrong-version"])
export type UnavailableReason = typeof UnavailableReason.Type

/**
 * O6: what C3Code can hold back of an agent in a terminal, if its hooks are installed.
 *   access   what the CLI asks by itself; its questions are in C3Code and in its terminal
 *   guarded  the commands that wait for the user's approval in every mode. Only a command written out
 *            is recognized, not one in a script: this is not a security boundary
 */
export const TerminalGate = Schema.Struct({
  access: TerminalAccess,
  guarded: Schema.Array(Schema.String),
})
export type TerminalGate = typeof TerminalGate.Type

export const ProviderInfo = Schema.Struct({
  provider: Provider,
  capabilities: Capabilities,
  /** False when no program is configured for it on this server. */
  available: Schema.Boolean,
  notices: Schema.Array(NoticeId),
  unavailableReason: Schema.NullOr(UnavailableReason),
  /** O5-3: its own CLI can run in a terminal on this server, so the user may choose that. */
  terminal: Schema.Boolean,
  /** O6: null when it cannot run in a terminal here. */
  terminalGate: Schema.NullOr(TerminalGate),
})
export type ProviderInfo = typeof ProviderInfo.Type
