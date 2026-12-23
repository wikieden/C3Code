/**
 * M6 plan 2.2: the user's repository, read only. Every read passes `readOnly`, so
 * `git status` does not refresh the user's index.
 */
import { createHash } from "node:crypto"
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync } from "node:fs"
import { homedir } from "node:os"
import { isAbsolute, join, relative, resolve } from "node:path"
import type { GitWarning } from "@c3code/contracts"
import { overlappingScopes } from "@c3code/core/git"
import type { Inspection } from "../../app/ports.ts"
import { configuredDrivers, type Git } from "./runner.ts"

export type { Inspection }

const lines = (text: string) => text.split("\n").filter((l) => l !== "")
const zsplit = (text: string) => text.split("\0").filter((l) => l !== "")

/** The repository's shared `.git` folder (the same for every worktree). */
export const commonDir = async (git: Git, repo: string): Promise<string | null> => {
  const dir = await git.out(repo, ["rev-parse", "--git-common-dir"], { readOnly: true })
  return dir === null ? null : resolve(repo, dir.trim())
}

/** Every file under a folder, with its content hash, in a stable order. Missing folders are empty. */
const hashTree = (hash: ReturnType<typeof createHash>, dir: string, label: string) => {
  if (!existsSync(dir)) return hash.update(`${label}: none\n`)
  const walk = (path: string) => {
    for (const name of readdirSync(path).toSorted()) {
      const full = join(path, name)
      const stat = lstatSync(full)
      const rel = `${label}/${relative(dir, full)}`
      if (stat.isSymbolicLink()) hash.update(`${rel} link ${readlinkSync(full)}\n`)
      else if (stat.isDirectory()) walk(full)
      else
        hash
          .update(`${rel} ${stat.mode.toString(8)} `)
          .update(readFileSync(full))
          .update("\n")
    }
  }
  walk(dir)
  return hash
}

/**
 * M6 plan 2.7 step 3: the user's repository config and hooks. An agent's approved git
 * command can change them (worktrees share `.git`), so merge and save compare this again.
 */
export const configHash = (common: string): string => {
  const hash = createHash("sha256")
  const config = join(common, "config")
  hash
    .update("config ")
    .update(existsSync(config) ? readFileSync(config) : "none")
    .update("\n")
  hashTree(hash, join(common, "hooks"), "hooks")
  hashTree(hash, join(common, "info"), "info")
  return hash.digest("hex")
}

/** `filter=x`, `merge=x` and `diff=x` in attribute files. */
const attributeDrivers = (text: string) => {
  const found = { filter: new Set<string>(), merge: new Set<string>(), diff: new Set<string>() }
  for (const line of lines(text)) {
    if (line.trimStart().startsWith("#")) continue
    for (const token of line.trim().split(/\s+/).slice(1)) {
      const match = /^(filter|merge|diff)=(.+)$/.exec(token)
      if (match !== null) found[match[1] as "filter" | "merge" | "diff"].add(match[2]!)
    }
  }
  return found
}

const refuse = (reason: string): Inspection => ({ head: null, refused: reason, warnings: [], configHash: null })

/**
 * What the user sees before approving a plan: the start commit, and every warning they
 * must acknowledge. Refuses a folder that is not a repository, a bare repository, and one
 * without a commit.
 */
export const inspectRepo = async (
  git: Git,
  repo: string,
  tasks: ReadonlyArray<{ readonly taskId: string; readonly scope: ReadonlyArray<string> }>,
  from?: string,
): Promise<Inspection> => {
  const read = (args: ReadonlyArray<string>) => git.out(repo, args, { readOnly: true })
  if ((await read(["rev-parse", "--is-bare-repository"]))?.trim() === "true") {
    return refuse("this is a bare repository, with no files to work on")
  }
  if ((await read(["rev-parse", "--is-inside-work-tree"]))?.trim() !== "true")
    return refuse("this is not a git repository")
  const head = (await read(["rev-parse", "--verify", "--quiet", `${from ?? "HEAD"}^{commit}`]))?.trim() ?? ""
  if (head === "") {
    return refuse(
      from === undefined
        ? "this repository has no commit to start from"
        : "the earlier task's changes are no longer in this repository",
    )
  }
  const common = await commonDir(git, repo)
  if (common === null) return refuse("could not find the repository's .git folder")

  const warnings: Array<GitWarning> = []
  const status = await read(["status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignore-submodules=none"])
  if (status === null) return refuse("could not read the repository's status")
  const changed = zsplit(status).filter((entry) => /^[ MADRCU?!]{2} /.test(entry))
  if (changed.length > 0) {
    warnings.push({
      kind: "uncommitted-changes",
      detail: `${changed.length} files have changes that are not committed; the agents start from ${from === undefined ? "the last commit" : "the earlier task's changes"} and do not see them`,
    })
  }
  const overlaps = overlappingScopes(tasks)
  if (overlaps.length > 0) {
    warnings.push({ kind: "overlapping-scopes", detail: `these tasks' scopes overlap: ${overlaps.join("; ")}` })
  }

  // Drivers that some attribute file uses and some config file sets.
  const configText = (await read(["config", "--get-regexp", "^(filter|merge|diff)\\."])) ?? ""
  const configured = configuredDrivers(configText)
  let attributes = ""
  const tree = (await read(["ls-tree", "-r", "-z", "--full-tree", head])) ?? ""
  const entries = zsplit(tree).map((entry) => {
    const [meta = "", path = ""] = entry.split("\t")
    return { mode: meta.split(" ")[0] ?? "", path }
  })
  for (const { path } of entries) {
    if (path === ".gitattributes" || path.endsWith("/.gitattributes")) {
      attributes += `${(await read(["cat-file", "blob", `${head}:${path}`])) ?? ""}\n`
    }
  }
  const info = join(common, "info", "attributes")
  if (existsSync(info)) attributes += `${readFileSync(info, "utf8")}\n`
  const home = git.options.home ?? homedir()
  const globalFile = (await read(["config", "--get", "core.attributesFile"]))?.trim()
  const globalPath =
    globalFile === undefined || globalFile === ""
      ? join(home, ".config", "git", "attributes")
      : globalFile.startsWith("~/")
        ? join(home, globalFile.slice(2))
        : isAbsolute(globalFile)
          ? globalFile
          : resolve(repo, globalFile)
  if (existsSync(globalPath)) attributes += `${readFileSync(globalPath, "utf8")}\n`
  const used = attributeDrivers(attributes)
  const replaced = [
    ...[...used.filter].filter((n) => n !== "lfs" && configured.filter.has(n)).map((n) => `filter ${n}`),
    ...[...used.merge].filter((n) => configured.merge.has(n)).map((n) => `merge driver ${n}`),
    ...[...used.diff].filter((n) => configured.diff.has(n)).map((n) => `diff driver ${n}`),
  ]
  // C3Code's own `-c core.fsmonitor=false` would hide the user's setting: read only theirs.
  const fsmonitor = ((await read(["config", "--show-scope", "--get-all", "core.fsmonitor"])) ?? "")
    .split("\n")
    .flatMap((line) => {
      const [scope = "", ...value] = line.split("\t")
      return scope === "" || scope === "command" ? [] : [value.join("\t").trim()]
    })
    .at(-1)
  if (fsmonitor !== undefined && fsmonitor !== "" && fsmonitor !== "false") replaced.push("core.fsmonitor")
  if (replaced.length > 0) {
    warnings.push({
      kind: "replaced-config",
      detail: `C3Code does not run these programs: ${replaced.join(", ")}. Filtered files are used as stored, and files with a custom merge driver count as conflicts when both sides change them`,
    })
  }
  if (used.filter.has("lfs")) {
    warnings.push({ kind: "lfs", detail: "Git LFS files appear as pointer files: the agents cannot see their content" })
  }
  if (entries.some((e) => e.mode === "160000" || e.path === ".gitmodules")) {
    warnings.push({ kind: "submodules", detail: "submodules are not checked out in the agents' worktrees" })
  }
  if ((await read(["config", "--get", "core.sparseCheckout"]))?.trim() === "true") {
    warnings.push({ kind: "sparse-checkout", detail: "the agents get every file, not only your sparse checkout" })
  }
  if ((await read(["rev-parse", "--is-shallow-repository"]))?.trim() === "true") {
    warnings.push({ kind: "shallow-clone", detail: "this is a shallow clone: history before it is missing" })
  }
  if ((await read(["config", "--get", "commit.gpgsign"]))?.trim() === "true") {
    warnings.push({ kind: "unsigned-commits", detail: "you sign commits, but C3Code's commits are not signed" })
  }
  return { head, refused: null, warnings, configHash: configHash(common) }
}
