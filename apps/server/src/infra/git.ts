/**
 * M3's scope rule, and the list of files a task changed for teams without the Git layer.
 * Every git call goes through src/infra/git/runner.ts (M6 plan 2.3).
 */
import { join } from "node:path"
import { makeGit } from "./git/runner.ts"

const lines = (text: string) => text.split("\n").filter((line) => line !== "")

/**
 * Files changed in a worktree since `base`: committed or not, and new files that git does
 * not ignore. Sorted, without repeats. Null if git could not tell.
 */
export const changedFiles = async (worktree: string, base: string): Promise<ReadonlyArray<string> | null> => {
  const git = makeGit({ workRoot: join(worktree, "..") })
  const tracked = await git.out(worktree, [
    "diff",
    "--no-ext-diff",
    "--no-textconv",
    "--name-only",
    "--no-renames",
    base,
  ])
  const untracked = await git.out(worktree, ["ls-files", "--others", "--exclude-standard"])
  if (tracked === null || untracked === null) return null
  return [...new Set([...lines(tracked), ...lines(untracked)])].toSorted()
}

/**
 * Files that no scope entry covers. An entry is a path inside the repository: it covers
 * that file, or everything under that folder. Patterns are not supported in M3.
 */
export const outsideScope = (changed: ReadonlyArray<string>, scope: ReadonlyArray<string>): ReadonlyArray<string> => {
  const entries = scope.map((s) => s.trim().replace(/^\.\//, "").replace(/\/+$/, "")).filter((s) => s !== "")
  return changed.filter((file) => !entries.some((s) => s === "." || file === s || file.startsWith(`${s}/`)))
}
