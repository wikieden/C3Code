/**
 * The Git side of a team as the interface wants to show it. These are the interface's own
 * shapes, used by the simulated backend until M6's contracts exist (M7 plan 3.5). They are
 * not in `packages/contracts`, and they will be replaced by M6's.
 */
export interface DiffLine {
  readonly kind: "add" | "del" | "ctx"
  readonly text: string
}

export interface FileChange {
  readonly path: string
  /** The task each change came from. Task source only, not line-level attribution. */
  readonly taskId: string
  readonly lines: ReadonlyArray<DiffLine>
}

export interface Conflict {
  readonly path: string
  readonly sides: ReadonlyArray<{ readonly taskId: string; readonly text: string }>
  /** What the lead proposes. It is applied only after the user confirms. */
  readonly proposal: string | null
}

export interface GitView {
  readonly project: { readonly repo: string; readonly branch: string; readonly uncommitted: number }
  readonly changes: ReadonlyArray<FileChange>
  readonly merged: ReadonlyArray<FileChange> | null
  readonly conflict: Conflict | null
  /** True when the result changed after the review, so the review must be done again. */
  readonly reviewStale: boolean
  readonly saved: { readonly branch: string } | null
}

/** What the user decides on the Git side. Each needs the user's own confirmation. */
export type GitAction =
  | { readonly _tag: "ConfirmConflictProposal" }
  | { readonly _tag: "AcceptOutside"; readonly taskId: string }
  | { readonly _tag: "SaveBranch"; readonly branch: string }
