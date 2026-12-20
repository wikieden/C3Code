/**
 * O4: what a terminal agent is doing, as facts with their source (ORCA-ROUTE-PLAN section 9).
 *
 *   hook       the agent's own CLI said so, through C3Code's hook: the only source that ends
 *              a turn or lets C3Code type the next message
 *   user       the user said the program is at an empty prompt
 *   terminal   the program's status reports in its terminal output (OSC 7501): shown beside
 *              the hook's state, or instead of it when hooks are missing or silent, and never
 *              acted on
 */
import * as Schema from "effect/Schema"

export const WaitingFor = Schema.Literals(["permission", "question"])
export type WaitingFor = typeof WaitingFor.Type

/**
 * `waiting`: a question is open in its terminal, so anything typed could answer it.
 * `unknown`: its session ended and no new one has started yet.
 */
export const ActivityState = Schema.Literals(["working", "waiting", "idle", "unknown"])
export type ActivityState = typeof ActivityState.Type

export const AgentActivity = Schema.Struct({
  state: ActivityState,
  waitingFor: Schema.NullOr(WaitingFor),
  /** The tool the open question is about, by the CLI's own name; what it was given is not kept. */
  tool: Schema.NullOr(Schema.String),
  source: Schema.Literals(["hook", "user"]),
  /** When it was reported. Null when the user said it. */
  at: Schema.NullOr(Schema.String),
  /** The CLI's session. A report from any other session, such as a nested agent's, does not count. */
  session: Schema.NullOr(Schema.String),
  /** The CLI's id for the prompt it works or last worked on. A turn's end with another id is late. */
  prompt: Schema.NullOr(Schema.String),
})
export type AgentActivity = typeof AgentActivity.Type

/** The program's own status report (OSC 7501), as last seen. Its text is not kept. */
export const ProgramStatus = Schema.Struct({
  state: Schema.Literals(["idle", "working", "blocked", "done", "error"]),
  kind: Schema.NullOr(Schema.Literals(["permission", "question", "auth"])),
  at: Schema.String,
})
export type ProgramStatus = typeof ProgramStatus.Type

/**
 * Whether C3Code's hooks were installed for this CLI when the launch started.
 *   changed     installed, but the entries or their approval no longer match: install again
 *   disabled    the user turned every hook off in the CLI's settings
 *   unreadable  the settings file could not be read or understood
 */
export const HookSetup = Schema.Literals(["installed", "not-installed", "changed", "disabled", "unreadable"])
export type HookSetup = typeof HookSetup.Type

/**
 * Who approves what an agent in a terminal does (the config's `terminal.access`).
 *   full  nobody: the CLI's own flag that skips its approvals
 *   auto  the CLI's own automatic reviewer, a model; the user only when the CLI still asks
 *   ask   the user: the CLI's own asking mode
 */
export const TerminalAccess = Schema.Literals(["full", "auto", "ask"])
export type TerminalAccess = typeof TerminalAccess.Type

/** One hook call, reduced by the provider's definition to what the rules need. */
export type HookFact =
  /** `switched`: the program itself moved to another session (clear, resume). */
  | { readonly _tag: "Session"; readonly session: string; readonly switched: boolean }
  | { readonly _tag: "SessionEnd"; readonly session: string }
  | { readonly _tag: "Prompt"; readonly session: string; readonly prompt: string | null }
  /** `closes`: this CLI starts no other tool while a question is open, so none is. */
  | { readonly _tag: "ToolStart"; readonly session: string; readonly closes: boolean }
  /** `tool` null: every tool it was running. */
  | { readonly _tag: "ToolEnd"; readonly session: string; readonly tool: string | null }
  | {
      readonly _tag: "Ask"
      readonly session: string
      readonly waitingFor: WaitingFor
      readonly tool: string | null
    }
  | {
      readonly _tag: "TurnEnd"
      readonly session: string
      readonly prompt: string | null
      readonly outcome: "completed" | "failed" | "interrupted"
    }

/** How long a hook state the program has left may stay silent before the terminal's own report is shown. */
export const HOOK_SILENCE_MS = 2 * 60_000

export interface ShownActivity {
  readonly state: ActivityState
  readonly waitingFor: WaitingFor | "sign-in" | null
  /** none: nothing has reported yet. */
  readonly source: "hook" | "user" | "terminal" | "none"
}
