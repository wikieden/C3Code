/** The few git commands C3Code runs in M3: worktrees and the files a task changed. */
import { execFile } from "node:child_process"

/** Runs git with a fixed environment. Returns its trimmed output, or null if it failed. */
export const git = (cwd: string, args: ReadonlyArray<string>): Promise<string | null> =>
  new Promise((resolve) => {
    execFile(
      "git",
      [...args],
      {
        cwd,
        timeout: 20_000,
        // No pager, no prompts, and none of the user's hooks or global settings change the output.
        env: {
          PATH: process.env.PATH ?? "/usr/bin:/bin",
          HOME: process.env.HOME ?? "",
          GIT_TERMINAL_PROMPT: "0",
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_PAGER: "cat",
          LC_ALL: "C",
        },
      },
      (error, stdout) => resolve(error === null ? stdout.trim() : null),
    )
  })

const lines = (text: string) => text.split("\n").filter((line) => line !== "")

/**
 * Files changed in a worktree since `base`: committed or not, and new files that git does
 * not ignore. Sorted, without repeats. Null if git could not tell.
 */
export const changedFiles = async (worktree: string, base: string): Promise<ReadonlyArray<string> | null> => {
  const tracked = await git(worktree, ["diff", "--name-only", "--no-renames", base])
  const untracked = await git(worktree, ["ls-files", "--others", "--exclude-standard"])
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
