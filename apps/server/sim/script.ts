/** What a simulated agent does. Tests write this to a file, and C3Code never reads it. */
import type { Plan } from "@c3code/contracts"
import type { McpVersion } from "./mcp.ts"

export interface Behavior {
  /** Wait this long in each turn. */
  readonly delayMs?: number
  /** Send every tool call twice at the same time, with the same request id. */
  readonly duplicateCalls?: boolean
  /** Question to ask before submitting. */
  readonly ask?: string
  /** Take the first turn but never finish it. */
  readonly hang?: boolean
  /** Exit in the middle of the first turn. */
  readonly exitMidTurn?: boolean
  readonly ignoreSigterm?: boolean
  /** Keep running after the server closes stdin. */
  readonly ignoreEof?: boolean
  /** After stdin closes, keep trying to submit with the old token. */
  readonly keepCalling?: boolean
  /** Start a child: in this group, in a new group, or a system program that also leaves its parent. */
  /** Report readiness incorrectly, or never. "claimed" reports a connection it never made. */
  readonly ready?: "never" | "failed" | "claimed" | "extra-tool" | "missing-tool" | "wrong-session"
  /** How the first turn ends, without doing any work. "refused" means it never starts (sim-b only). */
  readonly firstTurn?: "failed" | "interrupted" | "refused"
  /** Lead: after the first turn, start a turn by itself and try to change the plan before, during and after it.
   * It waits for the file `<log>.own-turn`. */
  readonly ownTurn?: boolean
  /** Send this line during the first turn. TOKEN is replaced with the real token. */
  readonly rawLine?: string
  /** Ask for approval in the first turn, and continue after the reply. */
  readonly askApproval?: boolean
  /** Send harmless messages, send each turn's start and end twice, and repeat old ends in later turns. */
  readonly noisy?: boolean
  /** sim-b only: send the turn's start and end before the reply that gives its id. */
  readonly endFirst?: boolean
  /** First try every message with its own token in it. */
  readonly leakToken?: boolean
  readonly child?: "same-group" | "new-group" | "orphaned-system"
  /**
   * M3, worker: steps to take in its task turn before submitting. Each "command" or "file"
   * step asks for approval and runs only if approved. "read" reads without asking, as the
   * CLIs allow; "sneak" writes a file without asking, which must stop the team.
   */
  readonly work?: ReadonlyArray<WorkStep>
  /** Log whether each of these variables is set in the agent's environment (M3 F8). */
  readonly envNames?: ReadonlyArray<string>
  /** M6, worker: steps for a rework turn instead of `work`. A conflict rework also resolves the conflict's files. */
  readonly rework?: ReadonlyArray<WorkStep>
  /**
   * O8, worker: submits a conflict rework with the markers still in the files. true: again and
   * again until it is taken. "once": resolves the conflict after the first refusal. "give-up":
   * ends its turn when refused.
   */
  readonly leaveMarkers?: boolean | "once" | "give-up"
  /** M6, lead: proposes this resolution when told about a merge conflict. */
  readonly proposeResolution?: string
  /** M6, lead: asks once for this task to be reworked when the review arrives. */
  readonly reworkAfterReview?: { readonly taskId: string; readonly note: string }
  /** O5-2, reviewer: comments on files, sent with its review. */
  readonly reviewComments?: ReadonlyArray<{
    readonly path: string
    readonly line: number | null
    readonly text: string
  }>
}

export type WorkStep =
  | { readonly kind: "command"; readonly command: string; readonly reason?: string }
  | { readonly kind: "file"; readonly path: string; readonly content: string }
  | { readonly kind: "read"; readonly path: string }
  | { readonly kind: "sneak"; readonly path: string; readonly content: string }
  /** M6: writes without asking and without saying so, as a CLI that only cooperates might (gate "cooperative"). */
  | { readonly kind: "silent"; readonly path: string; readonly content: string }
  /** M6: asks to change a file with conflict markers, then keeps both sides without the markers. */
  | { readonly kind: "resolve"; readonly path: string }

export interface Script {
  readonly log: string
  /** Where agents save their tokens, so tests know what to look for. Outside every searched folder. */
  readonly secrets: string
  /** Defaults to 2025-06-18 for sim-a and 2026-07-28 for sim-b. */
  readonly mcp?: Readonly<Partial<Record<"sim-a" | "sim-b", McpVersion>>>
  readonly plan: Plan
  /** Lead: try to assign a task before proposing the plan, and again while it waits for approval. */
  readonly assignEarly?: boolean
  /** Lead: answers by task id. Any other question goes to the user. */
  readonly answers?: Readonly<Record<string, string>>
  /** Keyed by "lead", "reviewer" or task id. */
  readonly behavior?: Readonly<Record<string, Behavior>>
  /**
   * How long the agent may run before it exits on its own (code 9). Defaults to 60 seconds,
   * so a failed test leaves nothing running. A run where a person decides needs longer.
   */
  readonly lifetimeMs?: number
}

export interface LogEntry {
  readonly at: number
  readonly pid: number
  readonly launchId: string
  readonly role: string
  readonly event: "ready" | "turn" | "call" | "result" | "turn-end" | "child" | "http" | "info" | "approval"
  readonly turnId?: string
  readonly data?: any
}
