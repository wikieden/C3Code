/**
 * M6 plan 2.3: the only place C3Code runs git.
 *
 * - Only the subcommands C3Code uses (`ALLOWED`), with extra rules for the ones that write:
 *   `update-ref` moves only C3Code's own refs, or creates a branch that must not exist yet;
 *   `checkout`, `clean` and `read-tree -u` run only inside C3Code's own worktrees.
 * - A fixed environment: no system config, no prompts, no pager, `LC_ALL=C`, and none of the
 *   `GIT_*` variables C3Code inherited. `HOME` stays, so the user's global ignore rules apply.
 * - No hooks: every call points `core.hooksPath` at an empty folder.
 * - No programs from config (decision 3): every filter in any config file becomes a no-op,
 *   every merge driver becomes "always conflicts", and diff drivers, textconv and fsmonitor
 *   are off. Command-line `-c` wins over every config file.
 *
 * A test can set `log` to get one JSON line per call, and checks every subcommand in it.
 */
import { execFile } from "node:child_process"
import type { GitCall, GitResult } from "../../app/ports.ts"
import { appendFileSync, mkdirSync, mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { isAbsolute, join, relative, resolve } from "node:path"

/** `merge-tree --write-tree` needs 2.38. */
export const MIN_GIT_VERSION = [2, 38] as const

/** Subcommands C3Code may run. Anything else is refused before git starts. */
export const ALLOWED: ReadonlySet<string> = new Set([
  "add",
  "cat-file",
  "check-ref-format",
  "checkout",
  "clean",
  "commit-tree",
  "config",
  "diff",
  "for-each-ref",
  "hash-object",
  "ls-files",
  "ls-tree",
  "merge-base",
  "merge-tree",
  "read-tree",
  "rev-parse",
  "status",
  "update-ref",
  "version",
  "worktree",
  "write-tree",
])

export type { GitCall, GitResult }

export interface GitOptions {
  /** C3Code's own worktrees live under here. `checkout`, `clean`, `read-tree -u` run only inside it. */
  readonly workRoot: string
  /** The HOME git sees. Defaults to C3Code's own. Tests use a folder with their own global config. */
  readonly home?: string | undefined
  /** Appends one JSON line per call here (tests). */
  readonly log?: string | undefined
  /** Milliseconds before a call is killed. */
  readonly timeout?: number | undefined
}

export class GitRefused extends Error {
  override readonly name = "GitRefused"
}

const EXTRA_ENV = new Set([
  "GIT_INDEX_FILE",
  "GIT_AUTHOR_NAME",
  "GIT_AUTHOR_EMAIL",
  "GIT_AUTHOR_DATE",
  "GIT_COMMITTER_NAME",
  "GIT_COMMITTER_EMAIL",
  "GIT_COMMITTER_DATE",
])

/** Options git takes before the subcommand that C3Code never passes itself. */
const subcommandOf = (args: ReadonlyArray<string>) => args[0] ?? ""

const inside = (root: string, path: string) => {
  const rel = relative(resolve(root), resolve(path))
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel))
}

/** Throws if a call is not one C3Code may make. */
export const checkCall = (options: GitOptions, call: GitCall): void => {
  const sub = subcommandOf(call.args)
  const rest = call.args.slice(1)
  if (!ALLOWED.has(sub)) throw new GitRefused(`git ${sub} is not allowed`)
  for (const key of Object.keys(call.env ?? {})) {
    if (!EXTRA_ENV.has(key)) throw new GitRefused(`${key} may not be set`)
  }
  const inWorkRoot = inside(options.workRoot, call.cwd)
  switch (sub) {
    case "config": {
      // Reading only.
      const reads = [
        "--get",
        "--get-all",
        "--get-regexp",
        "--list",
        "-l",
        "--null",
        "-z",
        "--show-scope",
        "--show-origin",
      ]
      if (!rest.every((a) => reads.includes(a) || !a.startsWith("-"))) throw new GitRefused("git config may only read")
      if (!rest.some((a) => a.startsWith("--get") || a === "--list" || a === "-l")) {
        throw new GitRefused("git config may only read")
      }
      return
    }
    case "update-ref": {
      const positional = rest.filter((a) => !a.startsWith("-"))
      if (rest.some((a) => a.startsWith("-") && a !== "--no-deref" && a !== "--create-reflog")) {
        throw new GitRefused("git update-ref: only plain updates")
      }
      const [ref = "", , old] = positional
      if (ref.startsWith("refs/c3code/") && !ref.includes("..")) return
      // A new branch must not exist yet: the old value "" means exactly that.
      if (ref.startsWith("refs/heads/") && positional.length === 3 && old === "") return
      // Saving a direct task again: git moves the branch only if it is still at this exact commit.
      if (ref.startsWith("refs/heads/") && positional.length === 3 && /^([0-9a-f]{40}|[0-9a-f]{64})$/.test(old ?? "")) {
        return
      }
      throw new GitRefused(`git update-ref may not move ${ref}`)
    }
    case "add":
      // Only into a temporary index, never the index of a checkout someone else uses.
      if (call.env?.GIT_INDEX_FILE === undefined) throw new GitRefused("git add needs a temporary index")
      return
    case "read-tree":
      if (rest.includes("-u") && !inWorkRoot) throw new GitRefused("git read-tree -u only in C3Code's worktrees")
      if (call.env?.GIT_INDEX_FILE === undefined && !inWorkRoot) {
        throw new GitRefused("git read-tree needs a temporary index outside C3Code's worktrees")
      }
      return
    case "checkout":
    case "clean":
      if (!inWorkRoot) throw new GitRefused(`git ${sub} only in C3Code's worktrees`)
      return
    case "worktree": {
      const [action = "", ...more] = rest
      if (action === "list") return
      if (action === "add") {
        const path = more.find((a) => !a.startsWith("-"))
        if (!more.includes("--detach") || path === undefined || !inside(options.workRoot, resolve(call.cwd, path))) {
          throw new GitRefused("git worktree add: detached, inside C3Code's folder")
        }
        return
      }
      throw new GitRefused(`git worktree ${action} is not allowed`)
    }
    case "diff":
      if (!rest.includes("--no-ext-diff") || !rest.includes("--no-textconv")) {
        throw new GitRefused("git diff needs --no-ext-diff --no-textconv")
      }
      return
    case "hash-object":
      if (rest.includes("-w")) throw new GitRefused("git hash-object may not write")
      return
    default:
      return
  }
}

let emptyHooks: string | undefined
/** An empty folder for `core.hooksPath`. Made once per process, 0700. */
const hooksDir = () => {
  if (emptyHooks === undefined) {
    const parent = join(tmpdir(), "c3code")
    mkdirSync(parent, { recursive: true, mode: 0o700 })
    emptyHooks = mkdtempSync(join(parent, "no-hooks-"))
  }
  return emptyHooks
}

const environment = (options: GitOptions, call: GitCall): NodeJS.ProcessEnv => ({
  PATH: process.env.PATH ?? "/usr/bin:/bin",
  HOME: options.home ?? process.env.HOME ?? "",
  GIT_TERMINAL_PROMPT: "0",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_PAGER: "cat",
  GIT_EDITOR: "false",
  GIT_ASKPASS: "",
  SSH_ASKPASS: "",
  LC_ALL: "C",
  ...(call.readOnly === true ? { GIT_OPTIONAL_LOCKS: "0" } : {}),
  ...call.env,
})

/** Settings that always apply, before the ones found in the repository's config. */
const fixed = () => [
  `core.hooksPath=${hooksDir()}`,
  "core.fsmonitor=false",
  "core.untrackedCache=false",
  "commit.gpgsign=false",
  "tag.gpgsign=false",
  "gc.auto=0",
  "maintenance.auto=false",
  "protocol.allow=never",
  "credential.helper=",
  "diff.external=",
  "core.pager=cat",
]

/** Raw call with the fixed settings only. */
const exec = (options: GitOptions, call: GitCall, settings: ReadonlyArray<string>): Promise<GitResult> => {
  checkCall(options, call)
  if (options.log !== undefined) {
    appendFileSync(options.log, `${JSON.stringify({ cwd: call.cwd, args: call.args })}\n`)
  }
  const args = [...settings.flatMap((s) => ["-c", s]), ...call.args]
  return new Promise((done) => {
    const child = execFile(
      "git",
      args,
      {
        cwd: call.cwd,
        env: environment(options, call),
        timeout: call.timeout ?? options.timeout ?? 60_000,
        maxBuffer: 64 * 1024 * 1024,
        encoding: "utf8",
      },
      (error, stdout, stderr) => {
        const code = error === null ? 0 : typeof error.code === "number" ? error.code : -1
        // Killed by its time limit; too much output also kills it, but says so in `code`.
        const timedOut = error !== null && error.killed === true && error.code !== "ERR_CHILD_PROCESS_STDIO_MAXBUFFER"
        done({ code, stdout, stderr, timedOut })
      },
    )
    if (call.input !== undefined) child.stdin?.end(call.input)
    else child.stdin?.end()
  })
}

/** Names of the filters, merge drivers and diff drivers set in any config file git reads. */
export const configuredDrivers = (text: string) => {
  const found = { filter: new Set<string>(), merge: new Set<string>(), diff: new Set<string>() }
  for (const line of text.split("\n")) {
    const key = line.split(/\s/, 1)[0] ?? ""
    const match = /^(filter|merge|diff)\.(.+)\.([^.]+)$/.exec(key)
    if (match === null) continue
    const [, kind, name, setting] = match as unknown as [string, "filter" | "merge" | "diff", string, string]
    if (kind === "merge" && setting !== "driver") continue
    if (kind === "diff" && setting !== "command" && setting !== "textconv") continue
    found[kind].add(name)
  }
  return found
}

/** The `-c` settings that turn every configured driver off (decision 3). */
export const overrides = (drivers: ReturnType<typeof configuredDrivers>): ReadonlyArray<string> => [
  ...[...drivers.filter].flatMap((n) => [
    `filter.${n}.clean=`,
    `filter.${n}.smudge=`,
    `filter.${n}.process=`,
    `filter.${n}.required=false`,
  ]),
  ...[...drivers.merge].map((n) => `merge.${n}.driver=false`),
  ...[...drivers.diff].flatMap((n) => [`diff.${n}.command=`, `diff.${n}.textconv=`]),
]

export interface Git {
  readonly options: GitOptions
  /** Runs one call. Lists the repository's drivers first, so a driver added a moment ago is covered too. */
  readonly run: (call: GitCall) => Promise<GitResult>
  /** Runs one call and returns its stdout, or null if git failed. */
  readonly out: (
    cwd: string,
    args: ReadonlyArray<string>,
    extra?: Omit<GitCall, "cwd" | "args">,
  ) => Promise<string | null>
}

export const makeGit = (options: GitOptions): Git => {
  const run = async (call: GitCall) => {
    checkCall(options, call)
    const listed = await exec(
      options,
      { cwd: call.cwd, args: ["config", "--get-regexp", "^(filter|merge|diff)\\."], timeout: call.timeout },
      fixed(),
    )
    // Exit 1 means none are set. Anything else: refuse rather than run without the overrides.
    if (listed.code !== 0 && listed.code !== 1) {
      const stderr = `could not read git config: ${listed.stderr}`
      return { code: listed.code, stdout: "", stderr, timedOut: listed.timedOut }
    }
    return exec(options, call, [...fixed(), ...overrides(configuredDrivers(listed.stdout))])
  }
  const out = async (cwd: string, args: ReadonlyArray<string>, extra?: Omit<GitCall, "cwd" | "args">) => {
    const result = await run({ ...extra, cwd, args })
    return result.code === 0 ? result.stdout : null
  }
  return { options, run, out }
}

/** "git version 2.54.0 (Apple Git-157)" → [2, 54]. */
export const parseVersion = (text: string): readonly [number, number] | null => {
  const match = /git version (\d+)\.(\d+)/.exec(text)
  return match === null ? null : [Number(match[1]), Number(match[2])]
}

/** Null if git is new enough, otherwise why not. */
export const checkVersion = async (git: Git, cwd: string): Promise<string | null> => {
  const text = await git.out(cwd, ["version"])
  const version = text === null ? null : parseVersion(text)
  if (version === null) return "could not run git"
  const [major, minor] = version
  const [needMajor, needMinor] = MIN_GIT_VERSION
  if (major > needMajor || (major === needMajor && minor >= needMinor)) return null
  return `git ${major}.${minor} is too old; C3Code needs ${needMajor}.${needMinor} or later`
}
