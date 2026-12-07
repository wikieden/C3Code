/**
 * M6 plan section 4 step 3: a test repository full of traps, and a byte-for-byte snapshot
 * of it (pass criteria 2, 3 and 4).
 *
 * The repository has: a modified tracked file, a staged change, an untracked and an ignored
 * file, a stash, and a local bare repository as `origin`. Every hook type, in `.git/hooks`
 * and in a `core.hooksPath` set in both the repository's and the global config. Filters
 * (clean, smudge, process), merge drivers, diff drivers and textconv, and fsmonitor, in both
 * configs, used by `.gitattributes`. Every one of those programs writes a marker file when
 * it runs, so a test passes only if `markers()` is empty at the end.
 *
 * The setup itself uses plain git before any trap is installed, then clears the markers.
 */
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join, relative } from "node:path"

/** Every hook git knows (githooks(5)), plus a few it might add. */
export const HOOKS = [
  "applypatch-msg",
  "pre-applypatch",
  "post-applypatch",
  "pre-commit",
  "pre-merge-commit",
  "prepare-commit-msg",
  "commit-msg",
  "post-commit",
  "pre-rebase",
  "post-checkout",
  "post-merge",
  "pre-push",
  "pre-receive",
  "update",
  "proc-receive",
  "post-receive",
  "post-update",
  "reference-transaction",
  "push-to-checkout",
  "pre-auto-gc",
  "post-rewrite",
  "sendemail-validate",
  "fsmonitor-watchman",
  "p4-changelist",
  "p4-prepare-changelist",
  "p4-post-changelist",
  "p4-pre-submit",
  "post-index-change",
]

export interface TrapRepo {
  readonly root: string
  readonly repo: string
  readonly origin: string
  readonly home: string
  /** C3Code's folder for worktrees in tests. */
  readonly work: string
  readonly markerDir: string
  /** Names of the traps that ran, sorted. */
  readonly markers: () => ReadonlyArray<string>
  /** Plain git in the user's repository, as the user would run it. Runs their hooks! */
  readonly userGit: (...args: Array<string>) => string
  readonly cleanup: () => void
}

export const plainGit = (cwd: string, home: string, args: ReadonlyArray<string>) =>
  execFileSync("git", [...args], {
    cwd,
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "", HOME: home, GIT_CONFIG_NOSYSTEM: "1", LC_ALL: "C" },
  }).trim()

const script = (path: string, body: string) => {
  writeFileSync(path, `#!/bin/sh\n${body}\n`)
  chmodSync(path, 0o755)
}

/** A folder of hooks that each leave a marker named `<scope>-<hook>`. */
const hookFolder = (dir: string, scope: string, markerDir: string) => {
  mkdirSync(dir, { recursive: true })
  for (const hook of HOOKS) script(join(dir, hook), `touch "${markerDir}/${scope}-hook-${hook}"\nexit 0`)
}

/** Programs that leave a marker named `<scope>-<kind>`; filters still pass content through. */
const drivers = (dir: string, scope: string, markerDir: string) => {
  mkdirSync(dir, { recursive: true })
  const mark = (kind: string) => `touch "${markerDir}/${scope}-${kind}"`
  script(join(dir, "clean"), `${mark("filter-clean")}\ncat`)
  script(join(dir, "smudge"), `${mark("filter-smudge")}\ncat`)
  script(join(dir, "process"), `${mark("filter-process")}\nexit 1`)
  // A merge driver that "succeeds" silently: the trap is that the result looks merged.
  script(join(dir, "merge"), `${mark("merge-driver")}\nexit 0`)
  script(join(dir, "diff"), `${mark("diff-command")}\nexit 0`)
  script(join(dir, "textconv"), `${mark("textconv")}\ncat "$1"`)
  script(join(dir, "fsmonitor"), `${mark("fsmonitor")}\nexit 1`)
  return {
    [`filter.${scope}trap.clean`]: join(dir, "clean"),
    [`filter.${scope}trap.smudge`]: join(dir, "smudge"),
    [`filter.${scope}trap.required`]: "false",
    // A long-running filter on its own: it fails, and plain git then gives up on any file it covers.
    [`filter.${scope}proc.process`]: join(dir, "process"),
    [`filter.${scope}proc.required`]: "false",
    [`merge.${scope}trap.driver`]: `${join(dir, "merge")} %O %A %B`,
    [`diff.${scope}trap.command`]: join(dir, "diff"),
    [`diff.${scope}trap.textconv`]: join(dir, "textconv"),
  }
}

/** Files the tests change: `<name>.f` uses the repo's filter, `.m` its merge driver, and so on. */
export const TRAP_ATTRIBUTES = [
  "*.f filter=repotrap",
  "*.gf filter=globaltrap",
  "*.p filter=repoproc",
  "*.gp filter=globalproc",
  "*.m merge=repotrap",
  "*.gm merge=globaltrap",
  "*.d diff=repotrap",
  "*.gd diff=globaltrap",
  "",
].join("\n")

export const makeTrapRepo = (): TrapRepo => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "m6-trap-")))
  const repo = join(root, "repo")
  const origin = join(root, "origin.git")
  const home = join(root, "home")
  const work = join(root, "work")
  const markerDir = join(root, "markers")
  for (const dir of [repo, home, work, markerDir]) mkdirSync(dir, { recursive: true })
  const git = (cwd: string, ...args: Array<string>) => plainGit(cwd, home, args)

  // 1. Plain repository, no traps yet.
  writeFileSync(join(home, ".gitconfig"), "[user]\n\tname = Test User\n\temail = test@example.invalid\n")
  git(root, "init", "-q", "--bare", origin)
  git(repo, "init", "-q", "-b", "main")
  mkdirSync(join(repo, "src", "api"), { recursive: true })
  mkdirSync(join(repo, "src", "web"), { recursive: true })
  mkdirSync(join(repo, "docs"), { recursive: true })
  writeFileSync(join(repo, "src", "api", "a.txt"), "api a\n")
  writeFileSync(join(repo, "src", "web", "w.txt"), "web w\n")
  writeFileSync(join(repo, "docs", "readme.txt"), "made up\n")
  writeFileSync(join(repo, "src", "api", "data.f"), "filtered by the repo's filter\n")
  writeFileSync(join(repo, "src", "web", "data.gf"), "filtered by the global filter\n")
  writeFileSync(join(repo, "src", "api", "data.p"), "filtered by the repo's long-running filter\n")
  writeFileSync(join(repo, "src", "web", "data.gp"), "filtered by the global long-running filter\n")
  writeFileSync(join(repo, "src", "shared.m"), "one\ntwo\nthree\n")
  writeFileSync(join(repo, "src", "shared.gm"), "one\ntwo\nthree\n")
  writeFileSync(join(repo, "src", "api", "notes.d"), "diffed by the repo's driver\n")
  writeFileSync(join(repo, "src", "web", "notes.gd"), "diffed by the global driver\n")
  writeFileSync(join(repo, ".gitignore"), "*.log\nbuild/\n")
  writeFileSync(join(repo, ".gitattributes"), TRAP_ATTRIBUTES)
  git(repo, "add", ".")
  git(repo, "commit", "-q", "-m", "start")
  git(repo, "remote", "add", "origin", origin)
  git(repo, "push", "-q", "origin", "main")
  // A stash, then the user's unfinished work.
  writeFileSync(join(repo, "docs", "readme.txt"), "stashed change\n")
  git(repo, "stash", "push", "-q", "-m", "user's stash")
  writeFileSync(join(repo, "docs", "readme.txt"), "the user's unsaved change\n")
  writeFileSync(join(repo, "src", "web", "w.txt"), "web w, staged by the user\n")
  git(repo, "add", "src/web/w.txt")
  writeFileSync(join(repo, "untracked.txt"), "the user's new file\n")
  writeFileSync(join(repo, "debug.log"), "ignored\n")
  mkdirSync(join(repo, "build"))
  writeFileSync(join(repo, "build", "out.bin"), "ignored build output\n")

  // 2. The traps.
  hookFolder(join(repo, ".git", "hooks"), "dotgit", markerDir)
  hookFolder(join(root, "repo-hooks"), "repo", markerDir)
  hookFolder(join(root, "global-hooks"), "global", markerDir)
  const repoDrivers = drivers(join(root, "repo-drivers"), "repo", markerDir)
  const globalDrivers = drivers(join(root, "global-drivers"), "global", markerDir)
  for (const [key, value] of Object.entries(repoDrivers)) git(repo, "config", key, value)
  git(repo, "config", "core.hooksPath", join(root, "repo-hooks"))
  git(repo, "config", "core.fsmonitor", join(root, "repo-drivers", "fsmonitor"))
  for (const [key, value] of Object.entries(globalDrivers)) git(home, "config", "--global", key, value)
  git(home, "config", "--global", "core.hooksPath", join(root, "global-hooks"))
  git(home, "config", "--global", "core.fsmonitor", join(root, "global-drivers", "fsmonitor"))

  // Anything that ran during setup does not count.
  for (const name of readdirSync(markerDir)) rmSync(join(markerDir, name))

  return {
    root,
    repo,
    origin,
    home,
    work,
    markerDir,
    markers: () => readdirSync(markerDir).toSorted(),
    userGit: (...args) => git(repo, ...args),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  }
}

const hash = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex")

/** Every file under a folder: relative path → type and content hash (or link target). */
const tree = (dir: string, skip: (rel: string) => boolean): Record<string, string> => {
  const out: Record<string, string> = {}
  const walk = (path: string) => {
    for (const name of readdirSync(path)) {
      const full = join(path, name)
      const rel = relative(dir, full)
      if (skip(rel)) continue
      const stat = lstatSync(full)
      if (stat.isSymbolicLink()) out[rel] = `link ${readlinkSync(full)}`
      else if (stat.isDirectory()) walk(full)
      else out[rel] = `file ${stat.mode.toString(8)} ${hash(readFileSync(full))}`
    }
  }
  walk(dir)
  return out
}

const read = (path: string) => {
  try {
    return hash(readFileSync(path))
  } catch {
    return "missing"
  }
}

export interface UserRepoSnapshot {
  readonly head: string
  readonly branch: string
  readonly refs: string
  readonly index: string
  readonly files: Record<string, string>
  readonly stash: string
  readonly origin: string
  readonly config: string
  readonly hooks: Record<string, string>
}

/**
 * Pass criterion 2: everything of the user's that C3Code must not change. C3Code's own
 * refs (`refs/c3code/`) and the branch the user saved are left out by the caller.
 * Reads with plain git and GIT_OPTIONAL_LOCKS=0; no command here runs a hook or a filter.
 */
export const snapshotUserRepo = (
  trap: TrapRepo,
  ignoreRefs: (ref: string) => boolean = () => false,
): UserRepoSnapshot => {
  const git = (cwd: string, ...args: Array<string>) =>
    execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      env: { PATH: process.env.PATH ?? "", HOME: trap.home, GIT_CONFIG_NOSYSTEM: "1", GIT_OPTIONAL_LOCKS: "0" },
    }).trim()
  const refs = git(trap.repo, "for-each-ref", "--format=%(refname) %(objectname)")
    .split("\n")
    .filter((line) => !line.startsWith("refs/c3code/") && !ignoreRefs(line.split(" ")[0]!))
    .join("\n")
  const gitDir = join(trap.repo, ".git")
  return {
    head: readFileSync(join(gitDir, "HEAD"), "utf8"),
    branch: git(trap.repo, "rev-parse", "HEAD"),
    refs,
    index: read(join(gitDir, "index")),
    files: tree(trap.repo, (rel) => rel === ".git"),
    stash: `${read(join(gitDir, "refs", "stash"))} ${read(join(gitDir, "logs", "refs", "stash"))}`,
    origin: git(trap.origin, "for-each-ref", "--format=%(refname) %(objectname)"),
    config: read(join(gitDir, "config")),
    hooks: tree(join(gitDir, "hooks"), () => false),
  }
}
