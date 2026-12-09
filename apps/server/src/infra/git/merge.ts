/**
 * M6 plan 2.5: merges in memory (`merge-tree --write-tree`) and writes commits with
 * `commit-tree`. No worktree is ever half merged. The same inputs always give the same
 * commits: the message, author and date are fixed by the inputs (decision 6).
 */
import type { MergeEntry } from "@c3code/contracts"
import { commitDate } from "./record.ts"
import type { Git } from "./runner.ts"

/** Decision 7: C3Code's refs for a team, outside `refs/heads`. */
export const teamRef = (teamId: string, name: string) => `refs/c3code/${teamId}/${name}`

/** Beyond this many new files, saving needs the user to look at the full list some other way. */
export const MAX_NEW_FILES = 1_000

const zsplit = (text: string) => text.split("\0").filter((l) => l !== "")

export type MergeOutcome =
  | {
      readonly _tag: "Merged"
      readonly entries: ReadonlyArray<MergeEntry>
      readonly commit: string
      readonly newFiles: ReadonlyArray<string>
      readonly newFilesComplete: boolean
    }
  | {
      readonly _tag: "Conflict"
      /** Tasks merged before the conflict. */
      readonly entries: ReadonlyArray<MergeEntry>
      /** The merge result the conflicting task was merged into. */
      readonly at: string
      readonly taskId: string
      readonly files: ReadonlyArray<string>
      /** The tree git wrote, with conflict markers in the conflicting files. */
      readonly tree: string
    }
  | { readonly _tag: "Failed"; readonly reason: string }

const isAncestor = async (git: Git, cwd: string, a: string, b: string) =>
  (await git.run({ cwd, args: ["merge-base", "--is-ancestor", a, b] })).code === 0

/** Merges two commits in memory. Exit 1 means a conflict; the tree is still written. */
export const mergeTree = async (git: Git, cwd: string, ours: string, theirs: string) => {
  const result = await git.run({
    cwd,
    args: ["merge-tree", "--write-tree", "-z", "--name-only", "--no-messages", ours, theirs],
  })
  if (result.code !== 0 && result.code !== 1) return null
  const [tree = "", ...files] = zsplit(result.stdout)
  return { tree, conflict: result.code === 1, files: [...new Set(files)].toSorted() }
}

/** Merge commits: the later parent's committer date, the user's identity, a fixed message. */
export const mergeCommit = async (
  git: Git,
  cwd: string,
  tree: string,
  parents: readonly [string, string],
  message: string,
  author: Readonly<Record<string, string>>,
) => {
  const dates = await Promise.all(parents.map((p) => commitDate(git, cwd, p)))
  const date = dates
    .filter((d): d is string => d !== null)
    .toSorted((a, b) => Number(b.split(" ")[0]) - Number(a.split(" ")[0]))[0]
  const env = { ...author, ...(date === undefined ? {} : { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }) }
  return (
    (await git.out(cwd, ["commit-tree", tree, "-p", parents[0], "-p", parents[1], "-m", message], { env }))?.trim() ??
    null
  )
}

/**
 * Starts from the team's start commit and merges each task's commit in the approved order.
 * A commit that already contains the result so far is taken as it is: the first task, and
 * a conflict resolution, whose parents include the result it resolved.
 */
export const mergeAll = async (
  git: Git,
  repo: string,
  base: string,
  tasks: ReadonlyArray<{ readonly taskId: string; readonly commit: string }>,
  author: Readonly<Record<string, string>>,
): Promise<MergeOutcome> => {
  let current = base
  const entries: Array<MergeEntry> = []
  for (const { taskId, commit } of tasks) {
    if (await isAncestor(git, repo, current, commit)) {
      current = commit
    } else {
      const merged = await mergeTree(git, repo, current, commit)
      if (merged === null) return { _tag: "Failed", reason: `could not merge task ${taskId}` }
      if (merged.conflict)
        return { _tag: "Conflict", entries, at: current, taskId, files: merged.files, tree: merged.tree }
      const made = await mergeCommit(git, repo, merged.tree, [current, commit], `C3Code: merge task ${taskId}`, author)
      if (made === null) return { _tag: "Failed", reason: `could not write the merge of task ${taskId}` }
      current = made
    }
    entries.push({ taskId, commit, result: current })
  }
  const added = await git.out(repo, [
    "diff",
    "--no-ext-diff",
    "--no-textconv",
    "--no-renames",
    "--diff-filter=A",
    "--name-only",
    "-z",
    base,
    current,
  ])
  if (added === null) return { _tag: "Failed", reason: "could not list the new files" }
  const all = zsplit(added).toSorted()
  return {
    _tag: "Merged",
    entries,
    commit: current,
    newFiles: all.slice(0, MAX_NEW_FILES),
    newFilesComplete: all.length <= MAX_NEW_FILES,
  }
}

/** Moves one of C3Code's refs, only if it still points where C3Code last left it. */
export const moveRef = async (git: Git, repo: string, ref: string, to: string, from: string | null) => {
  if (!ref.startsWith("refs/c3code/")) throw new Error(`not C3Code's ref: ${ref}`)
  const current = (await git.out(repo, ["rev-parse", "--verify", "--quiet", ref]))?.trim() ?? null
  if (current === to) return true
  const result = await git.run({ cwd: repo, args: ["update-ref", ref, to, from ?? current ?? ""] })
  return result.code === 0
}
