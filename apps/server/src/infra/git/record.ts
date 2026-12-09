/**
 * M6 plan 2.4 step 2 and 2.7: records a worktree's files as a commit, through a temporary
 * index (the agent's own index is never touched), and fingerprints its ignored files.
 */
import { createHash, randomUUID } from "node:crypto"
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import type { IgnoredFingerprint, Recorded, RecordOptions } from "../../app/ports.ts"
import type { Git } from "./runner.ts"

export type { IgnoredFingerprint, Recorded }

/** Ignored files beyond this many are not compared later; the user is told. */
export const MAX_IGNORED = 200_000
/** Files larger than this are not searched for conflict markers. */
const MAX_MARKER_BYTES = 2 * 1024 * 1024

const zsplit = (text: string) => text.split("\0").filter((l) => l !== "")

/** Decision 5: the user's own name and email, so the commits look like theirs. */
export const identity = async (git: Git, repo: string): Promise<Record<string, string>> => {
  const name = (await git.out(repo, ["config", "--get", "user.name"], { readOnly: true }))?.trim() || "C3Code"
  const email =
    (await git.out(repo, ["config", "--get", "user.email"], { readOnly: true }))?.trim() || "c3code@localhost"
  return { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email }
}

/** A commit's committer date in git's raw form ("1700000000 +0000"), for GIT_*_DATE. */
export const commitDate = async (git: Git, cwd: string, commit: string): Promise<string | null> => {
  const text = await git.out(cwd, ["cat-file", "commit", commit])
  const match = text === null ? null : /^committer .* (\d+ [+-]\d{4})$/m.exec(text)
  return match?.[1] ?? null
}

/** Thrown inside a record when a git call took longer than its limit. */
class TimedOut extends Error {}

/** Stdout of a call, or null if git failed; throws TimedOut if it took too long. */
const step = async (git: Git, cwd: string, args: ReadonlyArray<string>, env: Readonly<Record<string, string>>) => {
  const result = await git.run({ cwd, args, env })
  if (result.timedOut === true) throw new TimedOut()
  return result.code === 0 ? result.stdout : null
}

/**
 * Writes every file in the worktree that git does not ignore (tracked or not) as a commit
 * with these parents. `exclude`: files the agent's CLI created when it started. "timeout":
 * a git call took longer than the runner's limit (a very large worktree); the caller stops
 * and tells the user, and nothing is retried by itself (COMBINED-DESIGN 1.4).
 */
export const recordWorktree = async (
  git: Git,
  worktree: string,
  options: RecordOptions,
): Promise<Recorded | "timeout" | null> => {
  mkdirSync(options.scratch, { recursive: true, mode: 0o700 })
  const index = join(options.scratch, `index-${randomUUID()}`)
  const env = { GIT_INDEX_FILE: index }
  try {
    // From the worktree's own HEAD, so tracked files that match an ignore rule stay in.
    if ((await step(git, worktree, ["read-tree", "HEAD"], env)) === null) return null
    const pathspec = ["--", ".", ...options.exclude.map((f) => `:(exclude,literal)${f}`)]
    if ((await step(git, worktree, ["add", "-A", ...pathspec], env)) === null) return null
    const tree = (await step(git, worktree, ["write-tree"], env))?.trim()
    if (tree === undefined) return null
    const dates = options.date === undefined ? {} : { GIT_AUTHOR_DATE: options.date, GIT_COMMITTER_DATE: options.date }
    const parents = options.parents.flatMap((p) => ["-p", p])
    const made = await step(git, worktree, ["commit-tree", tree, ...parents, "-m", options.message], {
      ...options.author,
      ...dates,
    })
    const commit = made?.trim()
    return commit === undefined ? null : { commit, tree }
  } catch (error) {
    if (error instanceof TimedOut) return "timeout"
    throw error
  } finally {
    if (existsSync(index)) rmSync(index, { force: true })
  }
}

/** The tree of a worktree as it is now, without making a commit: for comparing with a record. */
export const worktreeTree = async (
  git: Git,
  worktree: string,
  exclude: ReadonlyArray<string>,
  scratch: string,
): Promise<string | null> => {
  mkdirSync(scratch, { recursive: true, mode: 0o700 })
  const index = join(scratch, `index-${randomUUID()}`)
  const env = { GIT_INDEX_FILE: index }
  try {
    if ((await git.out(worktree, ["read-tree", "HEAD"], { env })) === null) return null
    const pathspec = ["--", ".", ...exclude.map((f) => `:(exclude,literal)${f}`)]
    if ((await git.out(worktree, ["add", "-A", ...pathspec], { env })) === null) return null
    return (await git.out(worktree, ["write-tree"], { env }))?.trim() ?? null
  } finally {
    if (existsSync(index)) rmSync(index, { force: true })
  }
}

/**
 * Size and modification time of every ignored file, hashed: the optional part of a
 * checkpoint. It has a time budget (COMBINED-DESIGN 1.4): past it, the fingerprint is
 * skipped ("over-budget") rather than tried again, and the ignored files are not compared
 * later. Past MAX_IGNORED files, only the first ones are hashed ("too-many").
 */
export const ignoredFingerprint = async (
  git: Git,
  worktree: string,
  budgetMs: number,
): Promise<IgnoredFingerprint | null> => {
  const deadline = Date.now() + budgetMs
  const over: IgnoredFingerprint = { hash: "", complete: false, skipped: "over-budget" }
  const listed = await git.run({
    cwd: worktree,
    args: ["ls-files", "-o", "-i", "--exclude-standard", "-z"],
    timeout: Math.max(1, budgetMs),
  })
  if (listed.timedOut === true) return over
  if (listed.code !== 0) return null
  const files = zsplit(listed.stdout).toSorted()
  const hash = createHash("sha256")
  for (const [i, file] of files.slice(0, MAX_IGNORED).entries()) {
    if (i % 1000 === 0 && Date.now() > deadline) return over
    try {
      const stat = lstatSync(join(worktree, file))
      hash.update(`${file}\0${stat.size}\0${stat.mtimeMs}\0`)
    } catch {
      hash.update(`${file}\0missing\0`)
    }
  }
  if (Date.now() > deadline) return over
  const complete = files.length <= MAX_IGNORED
  return { hash: hash.digest("hex"), complete, skipped: complete ? null : "too-many" }
}

/** Files changed between two commits, sorted. */
export const changedBetween = async (
  git: Git,
  cwd: string,
  from: string,
  to: string,
): Promise<ReadonlyArray<string> | null> => {
  const out = await git.out(cwd, [
    "diff",
    "--no-ext-diff",
    "--no-textconv",
    "--no-renames",
    "--name-only",
    "-z",
    from,
    to,
  ])
  return out === null ? null : zsplit(out).toSorted()
}

/** Files that still hold a conflict marker line in this worktree. */
export const conflictMarkers = (worktree: string, files: ReadonlyArray<string>): ReadonlyArray<string> =>
  files.filter((file) => {
    const path = join(worktree, file)
    try {
      const stat = lstatSync(path)
      if (!stat.isFile() || stat.size > MAX_MARKER_BYTES) return false
      const text = readFileSync(path, "utf8")
      return /^<{7}( |$)/m.test(text) && /^>{7}( |$)/m.test(text)
    } catch {
      return false
    }
  })
