/**
 * M6 plan 2.5: what the user reads about the merged result. Each changed file with the
 * tasks whose commits changed it (from the commits, not line attribution), the diff, and
 * the current conflict's three versions of each file. Read from git when asked, never kept
 * in the team's state, and cut to a size (M5's wire budget).
 */
import type { ChangesView, Team } from "@c3code/contracts"
import { mergeable } from "@c3code/core/git"
import type { Git } from "./runner.ts"

/** The diff is cut beyond this many characters. */
export const MAX_DIFF = 200_000
/** Each version of a conflicting file is cut beyond this many characters. */
export const MAX_FILE_TEXT = 100_000

const zsplit = (text: string) => text.split("\0").filter((l) => l !== "")

const cut = (text: string, max: number) =>
  text.length > max ? { text: text.slice(0, max), truncated: true } : { text, truncated: false }

/** Files that differ between two commits, with git's status letter. Renames are a delete and an add. */
const changed = async (git: Git, cwd: string, from: string, to: string) => {
  const out = await git.out(cwd, [
    "diff",
    "--no-ext-diff",
    "--no-textconv",
    "--no-renames",
    "-z",
    "--name-status",
    from,
    to,
  ])
  if (out === null) return null
  const fields = zsplit(out)
  const files: Array<{ readonly path: string; readonly status: string }> = []
  for (let i = 0; i + 1 < fields.length; i += 2) files.push({ status: fields[i]!, path: fields[i + 1]! })
  return files
}

/** One version of a file: null when that side has no such file. */
const fileText = async (git: Git, cwd: string, commit: string | null, path: string) => {
  if (commit === null) return null
  const result = await git.run({ cwd, args: ["cat-file", "blob", `${commit}:${path}`] })
  if (result.code !== 0) return null
  const binary = result.stdout.includes("\0")
  return { ...cut(binary ? "" : result.stdout, MAX_FILE_TEXT), binary }
}

export const changesView = async (git: Git, repo: string, team: Team): Promise<ChangesView | string> => {
  const g = team.git
  if (g === null) return "this team does not use the Git layer"
  const base = g.base
  // Started from a direct task: its changes are saved with the team's, so they are shown too.
  const since = team.from?.base ?? base
  const commit = g.merge.commit
  let files: ChangesView["files"] = []
  let diff = ""
  let truncated = false
  if (base !== null && since !== null && commit !== null) {
    const all = await changed(git, repo, since, commit)
    if (all === null) return "could not read the merged result"
    // Which tasks changed each file: the files each task's merged commit changed from the start.
    const byTask = new Map<string, ReadonlySet<string>>()
    for (const entry of g.merge.entries) {
      const mine = await changed(git, repo, base, entry.commit)
      byTask.set(entry.taskId, new Set((mine ?? []).map((f) => f.path)))
    }
    files = all.map((f) => ({
      ...f,
      tasks: g.merge.entries.filter((e) => byTask.get(e.taskId)?.has(f.path) === true).map((e) => e.taskId),
    }))
    const text = await git.out(repo, ["diff", "--no-ext-diff", "--no-textconv", "--no-renames", since, commit])
    if (text === null) return "could not read the merged result"
    ;({ text: diff, truncated } = cut(text, MAX_DIFF))
  }
  let conflict: ChangesView["conflict"] = null
  const c = g.merge.conflict
  if (c !== null) {
    const theirs = mergeable(g, c.taskId)
    const ancestor =
      theirs === null ? null : ((await git.out(repo, ["merge-base", c.at, theirs]))?.trim().split("\n")[0] ?? null)
    conflict = await Promise.all(
      c.files.map(async (path) => ({
        path,
        base: await fileText(git, repo, ancestor, path),
        ours: await fileText(git, repo, c.at, path),
        theirs: await fileText(git, repo, theirs, path),
      })),
    )
  }
  return { base: since, commit, files, diff, truncated, conflict }
}
