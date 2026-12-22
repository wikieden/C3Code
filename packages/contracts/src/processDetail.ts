/**
 * The fixed reasons the server writes in `Agent.detail` (M7 round-1 finding). The interface
 * shows each one in the user's language; any other detail, such as an adapter's own refusal,
 * is shown as the server's words. The texts are also part of what agents are told, and of
 * the recorded replays, so they do not change.
 */
export const PROCESS_DETAIL = {
  neverStarted: "never started",
  restartedBeforeStart: "the server restarted before this agent was started",
  restartedUnchecked: "the server restarted; this agent's processes have not been checked",
  noneFound: "no processes from this launch were found",
  stillRunning: "processes from this launch are still running",
  notChecked: "could not check this launch's processes",
  noProgram: "no program is configured for this provider",
  noWorktree: "could not create the worktree",
  /** v0.1.2, a direct task: `git.inspection.refused` says why. */
  repoRefused: "the repository cannot be used",
  /** O3: ptyd could not start the program in a terminal. */
  noTerminal: "could not start the program in a terminal",
  /** O3: the first turn did not fit on the program's command line. */
  tooLong: "the task is too long to give the program on its command line",
} as const

export type ProcessDetailId = keyof typeof PROCESS_DETAIL

/** Which fixed reason this detail is, or null for any other text. */
export const processDetailId = (detail: string): ProcessDetailId | null =>
  (Object.keys(PROCESS_DETAIL) as Array<ProcessDetailId>).find((id) => PROCESS_DETAIL[id] === detail) ?? null
