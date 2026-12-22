/**
 * M6: the Git layer's state and the questions the rules ask about it. Pure: what happened
 * in the repository comes in as system commands from the outbox executor (app/git-flow/).
 */
import type { Git, Team, TaskGit } from "@c3code/contracts"
import { hasEnded, own } from "./team.ts"

export const emptyGit: Git = {
  inspection: null,
  base: null,
  configHash: null,
  tasks: {},
  reworks: 0,
  merge: { entries: [], commit: null, newFiles: [], newFilesComplete: true, conflict: null },
  review: null,
  blocked: null,
  save: null,
}

/** At most this many reworks for the whole team (ui-design 4.3). Then the user decides. */
export const MAX_REWORKS = 2

export const emptyTaskGit: TaskGit = {
  attempt: 0,
  startupFiles: [],
  record: null,
  outsideAccepted: false,
  unapprovedConfirmed: false,
  prepare: null,
  conflictBase: null,
  resolution: null,
}

export const taskGit = (git: Git, taskId: string): TaskGit => own(git.tasks, taskId) ?? emptyTaskGit

export const patchTask = (git: Git, taskId: string, patch: Partial<TaskGit>): Git => ({
  ...git,
  tasks: { ...git.tasks, [taskId]: { ...taskGit(git, taskId), ...patch } },
})

/** The worker of a task. */
export const workerOf = (team: Team, taskId: string) =>
  Object.values(team.agents).find((a) => a.role === "worker" && a.taskId === taskId)

/** Changes without a matching approval that the user has not confirmed yet. */
export const unconfirmed = (task: TaskGit): boolean => {
  const u = task.record?.unapproved ?? null
  return u !== null && u.files.length + u.tools.length > 0 && !task.unapprovedConfirmed
}

/**
 * Files that still hold conflict markers in what the worker delivered after being asked to
 * resolve a conflict, until the user resolves it or the task is done again.
 */
export const markersLeft = (task: TaskGit): ReadonlyArray<string> =>
  task.resolution === null ? (task.record?.markers ?? []) : []

/** The files a worker was last asked to resolve a conflict in; empty for any other task. */
export const conflictFilesOf = (team: Team, agentId: string): ReadonlyArray<string> => {
  const task = team.messages.findLast((m) => m.to === agentId && m.kind === "task")
  const rework = (task?.body as { readonly rework?: { readonly conflictFiles?: unknown } } | undefined)?.rework
  return Array.isArray(rework?.conflictFiles) ? rework.conflictFiles.filter((f) => typeof f === "string") : []
}

/**
 * What still stops a task from being merged, or null when it can be merged: recorded for
 * its current attempt, outside-scope files accepted, changes without approval confirmed, no
 * conflict markers left, and its worker no longer running.
 */
export const notReady = (team: Team, git: Git, taskId: string): string | null => {
  const task = taskGit(git, taskId)
  const worker = workerOf(team, taskId)
  if (worker === undefined || !hasEnded(worker.process)) return "its worker has not finished"
  if (task.record === null || task.record.attempt !== task.attempt) return "it has not been recorded"
  if (task.record.outside.length > 0 && !task.outsideAccepted) return "it changed files outside its scope"
  if (unconfirmed(task)) return "it has changes without a matching approval"
  if (markersLeft(task).length > 0) return "it still has conflict markers"
  return null
}

/** The commit merged for a task: the user's resolution of a conflict, or its record. */
export const mergeable = (git: Git, taskId: string): string | null => {
  const task = taskGit(git, taskId)
  return task.resolution ?? task.record?.commit ?? null
}

/** Tasks of the approved plan, in plan order. */
export const planTasks = (team: Team): ReadonlyArray<string> => team.approved?.plan.tasks.map((t) => t.taskId) ?? []

/**
 * The tasks the merged result should hold now, in order: those already merged that are still
 * ready, then the newly ready ones in plan order. Each with the commit to merge.
 */
export const wantedMerge = (
  team: Team,
  git: Git,
): ReadonlyArray<{ readonly taskId: string; readonly commit: string }> => {
  const ready = planTasks(team).filter((id) => notReady(team, git, id) === null)
  const order = [
    ...git.merge.entries.map((e) => e.taskId).filter((id) => ready.includes(id)),
    ...ready.filter((id) => !git.merge.entries.some((e) => e.taskId === id)),
  ]
  return order.map((taskId) => ({ taskId, commit: mergeable(git, taskId)! }))
}

/** True when the merged result holds every task of the plan at its latest commit, with no conflict. */
export const allMerged = (team: Team, git: Git): boolean => {
  const tasks = planTasks(team)
  if (tasks.length === 0 || git.merge.conflict !== null || git.merge.commit === null) return false
  const wanted = wantedMerge(team, git)
  return (
    wanted.length === tasks.length &&
    wanted.length === git.merge.entries.length &&
    wanted.every((w, i) => git.merge.entries[i]!.taskId === w.taskId && git.merge.entries[i]!.commit === w.commit)
  )
}

/** A review that applies to the merged result as it is now. */
export const reviewCurrent = (git: Git): boolean =>
  git.review !== null && git.review.status === "current" && git.review.commit === git.merge.commit

const norm = (s: string) => s.trim().replace(/^\.\//, "").replace(/\/+$/, "")
const inside = (a: string, b: string) =>
  a === "." || b === "." || a === b || b.startsWith(`${a}/`) || a.startsWith(`${b}/`)

/** Overlapping scopes: one task's scope entry is the same as, or inside, another task's. */
export const overlappingScopes = (
  tasks: ReadonlyArray<{ readonly taskId: string; readonly scope: ReadonlyArray<string> }>,
): ReadonlyArray<string> => {
  const pairs: Array<string> = []
  for (let i = 0; i < tasks.length; i++) {
    for (let j = i + 1; j < tasks.length; j++) {
      const a = tasks[i]!
      const b = tasks[j]!
      if (a.scope.some((x) => b.scope.some((y) => inside(norm(x), norm(y))))) pairs.push(`${a.taskId} and ${b.taskId}`)
    }
  }
  return pairs
}

/** Decision 7: C3Code's refs for a team, outside `refs/heads`. */
export const teamRef = (teamId: string, name: string) => `refs/c3code/${teamId}/${name}`

/**
 * Why a scope entry cannot be a path, or null. A lead once wrote "README.md (only the install
 * section)" and "read other files only", so its worker's right change was listed as outside.
 * It is a guess from the text, because a task may name files that do not exist yet. A name it
 * refuses by mistake can still be covered by its folder.
 */
export const scopeEntryProblem = (entry: string): string | null => {
  const path = norm(entry)
  if (path === "") return "it is empty"
  if (/^[/~]|^[A-Za-z]:[\\/]/.test(path)) return "it is not a path from the repository's root"
  const parts = path.split("/")
  if (parts.includes("..")) return "it is not a path from the repository's root"
  if (path.includes("*")) return "patterns are not supported; name the folder instead"
  const sentence =
    /[\n，。；：！？、（）]|[,;:]\s|\s\(/.test(path) || parts.some((part) => part.trim().split(/\s+/).length > 3)
  return sentence ? "it reads like a note, not a path" : null
}

/**
 * M3's scope rule: files that no scope entry covers. An entry is a path inside the
 * repository: it covers that file, or everything under that folder. No patterns.
 */
export const outsideScope = (changed: ReadonlyArray<string>, scope: ReadonlyArray<string>): ReadonlyArray<string> => {
  const entries = scope.map((s) => s.trim().replace(/^\.\//, "").replace(/\/+$/, "")).filter((s) => s !== "")
  return changed.filter((file) => !entries.some((s) => s === "." || file === s || file.startsWith(`${s}/`)))
}
