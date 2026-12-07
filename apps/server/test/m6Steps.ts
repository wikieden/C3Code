/**
 * M6: the user's Git steps in the end-to-end scenarios (plan section 4 step 10): confirm what
 * a cooperative agent changed without a matching approval, then save the reviewed result.
 */
import type { Team } from "@c3code/contracts"

/** The tasks whose changes without approval wait for the user's confirmation, once per record. */
export const toConfirm = (team: Team, seen: Set<string>): ReadonlyArray<string> =>
  Object.entries(team.git?.tasks ?? {}).flatMap(([taskId, task]) => {
    const u = task.record?.unapproved ?? null
    if (u === null || u.files.length + u.tools.length === 0 || task.unapprovedConfirmed) return []
    const key = `${taskId}:${task.record!.commit}`
    if (seen.has(key)) return []
    seen.add(key)
    return [taskId]
  })

/** The merged result has a current review, so the user may save it. */
export const reviewedResult = (team: Team) =>
  team.git !== null &&
  team.git.merge.commit !== null &&
  team.git.review?.status === "current" &&
  team.git.review.commit === team.git.merge.commit &&
  team.git

/** The branch the scenarios save to. */
export const SAVED_BRANCH = "c3code/result"
