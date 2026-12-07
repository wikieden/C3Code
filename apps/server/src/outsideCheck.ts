/**
 * M3 plan 3.1 and F7: what changed outside the worktrees during a run. A test takes one
 * snapshot before and one after, then compares them:
 *   - folders, such as the shared temporary folders: every file and folder, with its type,
 *     size and modification time (contents are never read);
 *   - the user's repository outside the worktrees: its checkout's status, HEAD, stashes,
 *     every ref except C3Code's own (`refs/c3code/`, M6 decision 7), the index file's
 *     bytes, and every file's bytes outside `.git` (M6 plan 3: a file changed twice shows
 *     the same status).
 *
 * This finds changes only in the places given. Writes anywhere else are not seen, and a
 * change by another program in a shared folder looks the same as one by an agent.
 */
import { createHash } from "node:crypto"
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, relative } from "node:path"
import { commonDir } from "./git/repo.ts"
import { makeGit } from "./git/runner.ts"

/** The most entries read in one folder tree. Beyond it the snapshot says it is incomplete. */
const MAX_ENTRIES = 200_000

export interface FolderSnapshot {
  readonly root: string
  /** Relative path → "type size mtime". */
  readonly entries: ReadonlyMap<string, string>
  /** True if some folder could not be read or the limit was reached: changes may be missed. */
  readonly incomplete: boolean
}

export interface RepoSnapshot {
  readonly repo: string
  /** Null if git could not tell. */
  readonly state: {
    readonly status: string
    readonly head: string
    readonly refs: string
    readonly stash: string
    readonly index: string
    readonly files: string
  } | null
}

export interface OutsideChanges {
  readonly folders: ReadonlyArray<{
    readonly root: string
    readonly added: ReadonlyArray<string>
    readonly changed: ReadonlyArray<string>
    readonly removed: ReadonlyArray<string>
    readonly incomplete: boolean
  }>
  readonly repo: { readonly repo: string; readonly changed: ReadonlyArray<string>; readonly unknown: boolean } | null
  /** True if nothing changed and every snapshot was complete. */
  readonly clean: boolean
}

const realOrSame = (path: string) => {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

/**
 * Every entry under `root`, except those under `ignore` (absolute paths, compared both as given
 * and as real paths: on macOS $TMPDIR is under /var, which is a link to /private/var). Links are
 * not followed. A folder inside `root` that cannot be read (macOS keeps several in $TMPDIR, such
 * as TemporaryItems) is recorded as unreadable: if it stays so, it compares the same; if it
 * becomes readable or unreadable, it shows as changed. Only an unreadable `root`, or too many
 * entries, makes the snapshot incomplete.
 */
export const snapshotFolder = (root: string, ignore: ReadonlyArray<string> = []): FolderSnapshot => {
  const entries = new Map<string, string>()
  let incomplete = false
  const skip = [...new Set(ignore.flatMap((i) => [i, realOrSame(i)]))]
  const walk = (dir: string, rel: string) => {
    let names: Array<string>
    try {
      names = readdirSync(dir)
    } catch {
      if (rel === "") incomplete = true
      else entries.set(rel, "dir unreadable")
      return
    }
    for (const name of names) {
      if (entries.size >= MAX_ENTRIES) {
        incomplete = true
        return
      }
      const path = join(dir, name)
      if (skip.some((i) => path === i || path.startsWith(`${i}/`))) continue
      const key = rel === "" ? name : `${rel}/${name}`
      let stat
      try {
        stat = lstatSync(path)
      } catch {
        // Removed while reading: the next snapshot shows it gone.
        continue
      }
      const type = stat.isDirectory() ? "dir" : stat.isSymbolicLink() ? "link" : stat.isFile() ? "file" : "other"
      // A folder's size and time change with every entry in it; its entries are compared instead.
      entries.set(key, type === "dir" ? "dir" : `${type} ${stat.size} ${stat.mtimeMs}`)
      if (type === "dir") walk(path, key)
    }
  }
  walk(root, "")
  return { root, entries, incomplete }
}

const sha = (data: string | Buffer) => createHash("sha256").update(data).digest("hex")
const fileHash = (path: string) => (existsSync(path) ? sha(readFileSync(path)) : "missing")

/** Every file outside `.git`, with its bytes, as one hash. */
const filesHash = (root: string) => {
  const hash = createHash("sha256")
  const walk = (dir: string) => {
    for (const name of readdirSync(dir).toSorted()) {
      const path = join(dir, name)
      const rel = relative(root, path)
      if (rel === ".git") continue
      const stat = lstatSync(path)
      if (stat.isSymbolicLink()) hash.update(`${rel} link ${readlinkSync(path)}\n`)
      else if (stat.isDirectory()) walk(path)
      else
        hash
          .update(`${rel} ${stat.mode.toString(8)} `)
          .update(readFileSync(path))
          .update("\n")
    }
  }
  walk(root)
  return hash.digest("hex")
}

/** The repository's state outside the worktrees. Reads only, through C3Code's git runner. */
export const snapshotRepo = async (repo: string): Promise<RepoSnapshot> => {
  const git = makeGit({ workRoot: join(tmpdir(), "c3code-no-worktrees") })
  const read = (args: ReadonlyArray<string>) => git.out(repo, args, { readOnly: true })
  const status = await read(["status", "--porcelain=v1", "--untracked-files=all", "--ignored"])
  const head = await read(["rev-parse", "HEAD"])
  const refs = await read(["for-each-ref", "--format=%(refname) %(objectname)"])
  const common = await commonDir(git, repo)
  if (status === null || head === null || refs === null || common === null) return { repo, state: null }
  const own = refs
    .split("\n")
    .filter((line) => line !== "" && !line.startsWith("refs/c3code/"))
    .join("\n")
  const stash = `${fileHash(join(common, "refs", "stash"))} ${fileHash(join(common, "logs", "refs", "stash"))}`
  const index = fileHash(join(common, "index"))
  return { repo, state: { status, head, refs: own, stash, index, files: filesHash(repo) } }
}

const compareFolder = (before: FolderSnapshot, after: FolderSnapshot) => ({
  root: before.root,
  added: [...after.entries.keys()].filter((k) => !before.entries.has(k)).toSorted(),
  changed: [...after.entries]
    .filter(([k, v]) => before.entries.has(k) && before.entries.get(k) !== v)
    .map(([k]) => k)
    .toSorted(),
  removed: [...before.entries.keys()].filter((k) => !after.entries.has(k)).toSorted(),
  incomplete: before.incomplete || after.incomplete,
})

export const compareOutside = (
  before: { readonly folders: ReadonlyArray<FolderSnapshot>; readonly repo: RepoSnapshot | null },
  after: { readonly folders: ReadonlyArray<FolderSnapshot>; readonly repo: RepoSnapshot | null },
): OutsideChanges => {
  const folders = before.folders.map((b) => {
    const a = after.folders.find((f) => f.root === b.root)
    return a === undefined
      ? { root: b.root, added: [], changed: [], removed: [], incomplete: true }
      : compareFolder(b, a)
  })
  let repo: OutsideChanges["repo"] = null
  if (before.repo !== null) {
    const b = before.repo.state
    const a = after.repo?.state ?? null
    repo =
      b === null || a === null
        ? { repo: before.repo.repo, changed: [], unknown: true }
        : {
            repo: before.repo.repo,
            changed: (["status", "head", "refs", "stash", "index", "files"] as const).filter((k) => a[k] !== b[k]),
            unknown: false,
          }
  }
  const clean =
    folders.every((f) => !f.incomplete && f.added.length + f.changed.length + f.removed.length === 0) &&
    (repo === null || (!repo.unknown && repo.changed.length === 0))
  return { folders, repo, clean }
}
