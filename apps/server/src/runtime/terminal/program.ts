/**
 * O3: what the terminal runtime needs to know about one CLI. Each provider that can run in a
 * terminal declares one (runtime/providers); the runtime itself never names a provider.
 */

import type { HookDefinition } from "./hooks.ts"

/**
 * "full": the CLI's own flag that skips its approvals (the Orca route's default, decision of
 * ORCA-ROUTE-PLAN section 1). "ask": the CLI's own asking mode, named on every start so the
 * user's default settings cannot replace it; the CLI asks in its own terminal, which C3Code
 * neither sees nor answers until O6.
 */
export type TerminalAccess = "full" | "ask"

export interface TerminalProgram {
  /** O4: how its hooks are installed and read. */
  readonly hooks: HookDefinition
  /**
   * The arguments after the configured ones: the access flags, then `--` and the first
   * turn's text (Orca's `argvPromptSeparator`, so a task such as `-x` or `help` stays a task).
   */
  readonly args: (options: {
    readonly access: TerminalAccess
    readonly cwd: string
    /** O5: the launch's folder for the `c3code` command (infra/calls/files.ts). */
    readonly calls: string
    readonly text: string | null
  }) => ReadonlyArray<string>
  /**
   * Typed before a pasted message, or null. Claude acts on pasted text only where the user's
   * own typed words ask it to (Orca's `pasteNeedsTypedRequest`).
   */
  readonly typedLead: string | null
  /**
   * One more Enter this many milliseconds after the first, or null. Codex can show its input
   * box before Enter works there; an Enter on an empty box does nothing (Orca's
   * `submitRetryDelayMs`).
   */
  readonly extraEnterMs: number | null
}

/** The text before `--`, then the task: the same layout for every CLI that takes one. */
export const withTask = (flags: ReadonlyArray<string>, text: string | null): ReadonlyArray<string> =>
  text === null ? flags : [...flags, "--", text]
