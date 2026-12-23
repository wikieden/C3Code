/**
 * v0.1.2: why a direct task was not saved, or no team can start from it, as the rules and the Git
 * steps say it. The interface shows each one in the user's language; any other reason is shown as
 * the server's words. They are kept in events, so they do not change.
 */
export const SAVE_REASON = {
  noAgent: "this task has no agent",
  unchecked: "C3Code could not check whether the agent's processes ended",
  starting: "the agent is starting",
  working: "the agent is working; save when it has finished",
  reading: "C3Code is still reading the changes; try again in a moment",
  nothing: "there are no changes to save",
  unapproved: "it has changes without a matching approval; look at them first",
  notSeen: "the changes are not those you looked at; look at them again",
  filesChanged: "files changed after the agent's last turn; look at the changes again",
  configChanged:
    "the repository's config or hooks changed since the task started; an agent's command can do that. Look at them, then save again to accept them",
  configUnreadable: "could not read the repository's config",
  noCommit: "could not make the commit",
  noBranch: "could not write the branch",
} as const

/** The reasons that name the branch. */
export const SAVE_BRANCH_REASON = {
  invalid: (branch: string) => `"${branch}" is not a valid branch name`,
  movedSince: (branch: string) => `the branch "${branch}" was changed after the last save; use another name`,
  exists: (branch: string) => `a branch named "${branch}" already exists; it was not changed`,
  checkedOut: (branch: string) => `the branch "${branch}" is checked out in a folder; use another name`,
} as const

export type SaveReasonId = keyof typeof SAVE_REASON | keyof typeof SAVE_BRANCH_REASON

/** Which fixed reason this is, for a save to `branch`, or null for any other text. */
export const saveReasonId = (reason: string, branch = ""): SaveReasonId | null =>
  (Object.keys(SAVE_REASON) as Array<keyof typeof SAVE_REASON>).find((id) => SAVE_REASON[id] === reason) ??
  (Object.keys(SAVE_BRANCH_REASON) as Array<keyof typeof SAVE_BRANCH_REASON>).find(
    (id) => SAVE_BRANCH_REASON[id](branch) === reason,
  ) ??
  null
