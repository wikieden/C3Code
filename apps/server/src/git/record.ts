/**
 * M6 plan 2.4 step 2 and 2.7: records a worktree's files as a commit, through a temporary
 * index (the agent's own index is never touched), and fingerprints its ignored files.
 */
import { createHash, randomUUID } from "node:crypto"
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import type { Git } from "./runner.ts"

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

export interface Recorded {
  readonly commit: string
  readonly tree: string
}

/**
 * Writes every file in the worktree that git does not ignore (tracked or not) as a commit
 * with these parents. `exclude`: files the agent's CLI created when it started.
 */
export const recordWorktree = async (
  git: Git,
  worktree: string,
  options: {
    readonly parents: ReadonlyArray<string>
    readonly message: string
    readonly exclude: ReadonlyArray<string>
    readonly author: Readonly<Record<string, string>>
    readonly date?: string | undefined
    readonly scratch: string
  },
): Promise<Recorded | null> => {
  mkdirSync(options.scratch, { recursive: true, mode: 0o700 })
  const index = join(options.scratch, `index-${randomUUID()}`)
  const env = { GIT_INDEX_FILE: index }
  try {
    // From the worktree's own HEAD, so tracked files that match an ignore rule stay in.
    if ((await git.out(worktree, ["read-tree", "HEAD"], { env })) === null) return null
    const pathspec = ["--", ".", ...options.exclude.map((f) => `:(exclude,literal)${f}`)]
    if ((await git.out(worktree, ["add", "-A", ...pathspec], { env })) === null) return null
    const tree = (await git.out(worktree, ["write-tree"], { env }))?.trim()
    if (tree === undefined) return null
    const dates = options.date === undefined ? {} : { GIT_AUTHOR_DATE: options.date, GIT_COMMITTER_DATE: options.date }
    const commit = (
      await git.out(
        worktree,
        ["commit-tree", tree, ...options.parents.flatMap((p) => ["-p", p]), "-m", options.message],
        {
          env: { ...options.author, ...dates },
        },
      )
    )?.trim()
    return commit === undefined ? null : { commit, tree }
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

/** Size and modification time of every ignored file, hashed. `complete` false past MAX_IGNORED. */
export const ignoredFingerprint = async (
  git: Git,
  worktree: string,
): Promise<{ readonly hash: string; readonly complete: boolean } | null> => {
  const listed = await git.out(worktree, ["ls-files", "-o", "-i", "--exclude-standard", "-z"])
  if (listed === null) return null
  const files = zsplit(listed).toSorted()
  const hash = createHash("sha256")
  for (const file of files.slice(0, MAX_IGNORED)) {
    try {
      const stat = lstatSync(join(worktree, file))
      hash.update(`${file}\0${stat.size}\0${stat.mtimeMs}\0`)
    } catch {
      hash.update(`${file}\0missing\0`)
    }
  }
  return { hash: hash.digest("hex"), complete: files.length <= MAX_IGNORED }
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
