/**
 * M3 plan 3.1 and F7: what changed outside the worktrees during a run. A test takes one
 * snapshot before and one after, then compares them:
 *   - folders, such as the shared temporary folders: every file and folder, with its type,
 *     size and modification time (contents are never read);
 *   - the user's repository outside the worktrees: its checkout's status, HEAD, stashes and
 *     every ref except C3Code's own worker branches (`c3code/...`).
 *
 * This finds changes only in the places given. Writes anywhere else are not seen, and a
 * change by another program in a shared folder looks the same as one by an agent.
 */
import { lstatSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { git } from "./git.ts"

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

/** Every entry under `root`, except those under `ignore` (absolute paths). Links are not followed. */
export const snapshotFolder = (root: string, ignore: ReadonlyArray<string> = []): FolderSnapshot => {
  const entries = new Map<string, string>()
  let incomplete = false
  const walk = (dir: string, rel: string) => {
    let names: Array<string>
    try {
      names = readdirSync(dir)
    } catch {
      incomplete = true
      return
    }
    for (const name of names) {
      if (entries.size >= MAX_ENTRIES) {
        incomplete = true
        return
      }
      const path = join(dir, name)
      if (ignore.some((i) => path === i || path.startsWith(`${i}/`))) continue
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

/** The repository's state outside the worktrees. */
export const snapshotRepo = async (repo: string): Promise<RepoSnapshot> => {
  const status = await git(repo, ["status", "--porcelain=v1", "--untracked-files=all", "--ignored"])
  const head = await git(repo, ["rev-parse", "HEAD"])
  const refs = await git(repo, ["for-each-ref", "--format=%(refname) %(objectname)"])
  const stash = await git(repo, ["stash", "list"])
  if (status === null || head === null || refs === null || stash === null) return { repo, state: null }
  const own = refs
    .split("\n")
    .filter((line) => line !== "" && !line.startsWith("refs/heads/c3code/"))
    .join("\n")
  return { repo, state: { status, head, refs: own, stash } }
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
            changed: (["status", "head", "refs", "stash"] as const).filter((k) => a[k] !== b[k]),
            unknown: false,
          }
  }
  const clean =
    folders.every((f) => !f.incomplete && f.added.length + f.changed.length + f.removed.length === 0) &&
    (repo === null || (!repo.unknown && repo.changed.length === 0))
  return { folders, repo, clean }
}
