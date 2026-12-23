/**
 * M6 plan 2.3 and section 4 step 2: C3Code's git runner, on a repository full of traps.
 * Pass criteria 3 and 4 at the level of single git calls: every operation the Git layer
 * uses, and not one hook, filter, driver or fsmonitor runs. The full flow repeats this
 * check end to end (m6-flow.test.ts).
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  ALLOWED,
  checkCall,
  checkVersion,
  configuredDrivers,
  GitRefused,
  makeGit,
  parseVersion,
} from "../src/infra/git/runner.ts"
import { makeTrapRepo, snapshotUserRepo, type TrapRepo } from "./gitFixture.ts"

let trap: TrapRepo
afterEach(() => trap?.cleanup())

const setup = () => {
  trap = makeTrapRepo()
  const log = join(trap.root, "git-calls.jsonl")
  const git = makeGit({ workRoot: trap.work, home: trap.home, log })
  const calls = () =>
    existsSync(log)
      ? readFileSync(log, "utf8")
          .split("\n")
          .filter((l) => l !== "")
          .map((l) => JSON.parse(l) as { cwd: string; args: Array<string> })
      : []
  return { git, calls }
}

const must = (value: string | null) => {
  expect(value).not.toBeNull()
  return value!.trim()
}

describe("M6 2.3: only the subcommands C3Code uses", () => {
  const options = { workRoot: "/work" }
  const refused = (args: Array<string>, extra: { cwd?: string; env?: Record<string, string> } = {}) => {
    expect(() => checkCall(options, { cwd: extra.cwd ?? "/repo", args, env: extra.env })).toThrow(GitRefused)
  }

  it("refuses everything that talks to a remote, rewrites history or touches the user's checkout", () => {
    for (const sub of [
      "push",
      "fetch",
      "pull",
      "clone",
      "remote",
      "gc",
      "commit",
      "merge",
      "rebase",
      "stash",
      "reset",
      "tag",
      "branch",
      "switch",
      "restore",
      "notes",
      "submodule",
      "filter-branch",
      "maintenance",
      "prune",
    ]) {
      expect(ALLOWED.has(sub)).toBe(false)
      refused([sub])
    }
  })

  it("moves only C3Code's refs, and creates a branch only if it does not exist", () => {
    expect(() =>
      checkCall(options, { cwd: "/repo", args: ["update-ref", "refs/c3code/t/merge", "abc", "def"] }),
    ).not.toThrow()
    expect(() =>
      checkCall(options, { cwd: "/repo", args: ["update-ref", "refs/heads/saved", "abc", ""] }),
    ).not.toThrow()
    refused(["update-ref", "refs/heads/main", "abc"])
    refused(["update-ref", "refs/heads/main", "abc", "def"])
    refused(["update-ref", "refs/heads/main", "abc", "0".repeat(39)])
    // A direct task saved again: only from the exact commit it was left at.
    expect(() =>
      checkCall(options, { cwd: "/repo", args: ["update-ref", "refs/heads/saved", "abc", "d".repeat(40)] }),
    ).not.toThrow()
    refused(["update-ref", "HEAD", "abc"])
    refused(["update-ref", "-d", "refs/c3code/t/merge"])
    refused(["update-ref", "--stdin"])
    refused(["update-ref", "refs/remotes/origin/main", "abc"])
  })

  it("changes files only inside C3Code's worktrees, and indexes only through a temporary index", () => {
    refused(["checkout", "--detach", "--force", "abc"], { cwd: "/repo" })
    refused(["clean", "-fdx"], { cwd: "/repo" })
    refused(["read-tree", "-u", "--reset", "abc"], { cwd: "/repo" })
    refused(["read-tree", "abc"], { cwd: "/repo" })
    refused(["add", "-A"], { cwd: "/work/w1" })
    expect(() =>
      checkCall(options, { cwd: "/work/w1", args: ["checkout", "--detach", "--force", "abc"] }),
    ).not.toThrow()
    expect(() =>
      checkCall(options, { cwd: "/repo", args: ["add", "-A"], env: { GIT_INDEX_FILE: "/work/tmp-index" } }),
    ).not.toThrow()
    refused(["worktree", "add", "-b", "x", "/work/w1", "abc"])
    refused(["worktree", "add", "--detach", "/elsewhere/w1", "abc"])
    refused(["worktree", "remove", "/work/w1"])
    refused(["worktree", "prune"])
  })

  it("reads config but never writes it; diffs without external programs; never sets GIT_DIR", () => {
    refused(["config", "user.name", "x"])
    refused(["config", "--unset", "core.hooksPath"])
    refused(["config", "--global", "--get", "user.name"])
    expect(() => checkCall(options, { cwd: "/repo", args: ["config", "--get", "user.name"] })).not.toThrow()
    refused(["diff", "abc", "def"])
    refused(["hash-object", "-w", "file"])
    refused(["rev-parse", "HEAD"], { env: { GIT_DIR: "/elsewhere" } })
  })
})

describe("M6 2.3: the environment", () => {
  it("drops inherited GIT_* variables", async () => {
    const { git } = setup()
    const saved = process.env.GIT_DIR
    process.env.GIT_DIR = join(trap.origin)
    try {
      expect(must(await git.out(trap.repo, ["rev-parse", "--show-toplevel"]))).toBe(trap.repo)
    } finally {
      if (saved === undefined) delete process.env.GIT_DIR
      else process.env.GIT_DIR = saved
    }
  })

  it("lists every filter and driver in the repository's and the global config", async () => {
    const { git } = setup()
    const text = must(await git.out(trap.repo, ["config", "--get-regexp", "^(filter|merge|diff)\\."]))
    const found = configuredDrivers(text)
    expect([...found.filter].toSorted()).toEqual(["globalproc", "globaltrap", "repoproc", "repotrap"])
    expect([...found.merge].toSorted()).toEqual(["globaltrap", "repotrap"])
    expect([...found.diff].toSorted()).toEqual(["globaltrap", "repotrap"])
  })

  it("checks the version: 2.38 or later", async () => {
    const { git } = setup()
    expect(parseVersion("git version 2.54.0 (Apple Git-157)")).toEqual([2, 54])
    expect(parseVersion("git version 2.37.9")).toEqual([2, 37])
    expect(parseVersion("nonsense")).toBeNull()
    expect(await checkVersion(git, trap.repo)).toBeNull()
  })
})

describe("M6 pass criteria 3 and 4: no hook, filter, driver or fsmonitor runs", () => {
  it("through every operation of the Git layer", async () => {
    const { git, calls } = setup()
    const repo = trap.repo
    const userBefore = snapshotUserRepo(trap)

    // Reading the user's repository.
    const head = must(await git.out(repo, ["rev-parse", "HEAD"]))
    must(await git.out(repo, ["status", "--porcelain=v1", "-z", "--untracked-files=all"], { readOnly: true }))
    must(await git.out(repo, ["ls-files", "-o", "-i", "--exclude-standard", "-z"], { readOnly: true }))
    must(await git.out(repo, ["rev-parse", "--git-common-dir"]))
    must(await git.out(repo, ["for-each-ref", "--format=%(refname)"]))

    // Two worktrees from the start commit (smudge would run on checkout; post-checkout too).
    const w1 = join(trap.work, "w1")
    const w2 = join(trap.work, "w2")
    must(await git.out(repo, ["worktree", "add", "--detach", w1, head]))
    must(await git.out(repo, ["worktree", "add", "--detach", w2, head]))
    expect(readFileSync(join(w1, "src", "api", "data.f"), "utf8")).toBe("filtered by the repo's filter\n")

    // Each changes the same lines of the files with custom merge drivers, and other files.
    writeFileSync(join(w1, "src", "shared.m"), "one\nTWO from w1\nthree\n")
    writeFileSync(join(w2, "src", "shared.m"), "one\nTWO from w2\nthree\n")
    writeFileSync(join(w1, "src", "shared.gm"), "one\nTWO from w1\nthree\n")
    writeFileSync(join(w2, "src", "shared.gm"), "one\nTWO from w2\nthree\n")
    writeFileSync(join(w1, "src", "api", "data.f"), "changed by w1\n")
    writeFileSync(join(w2, "src", "web", "data.gf"), "changed by w2\n")
    writeFileSync(join(w1, "src", "api", "notes.d"), "changed by w1\n")
    writeFileSync(join(w2, "src", "api", "new.txt"), "new from w2\n")

    // Recording each worktree through a temporary index (clean would run on add).
    const record = async (worktree: string, name: string) => {
      const env = { GIT_INDEX_FILE: join(trap.root, `${name}.index`) }
      must(await git.out(worktree, ["read-tree", head], { env }))
      must(await git.out(worktree, ["add", "-A"], { env }))
      const tree = must(await git.out(worktree, ["write-tree"], { env }))
      return must(await git.out(worktree, ["commit-tree", tree, "-p", head, "-m", `task ${name}`]))
    }
    const c1 = await record(w1, "w1")
    const c2 = await record(w2, "w2")
    must(await git.out(repo, ["update-ref", "refs/c3code/team/tasks/w1", c1, ""]))
    must(await git.out(repo, ["update-ref", "refs/c3code/team/tasks/w2", c2, ""]))

    // Diffs (diff drivers and textconv would run).
    must(await git.out(repo, ["diff", "--no-ext-diff", "--no-textconv", "--name-status", "-z", head, c1]))
    must(await git.out(repo, ["diff", "--no-ext-diff", "--no-textconv", head, c1]))
    must(await git.out(w1, ["diff", "--no-ext-diff", "--no-textconv", "--stat"]))

    // Merging: the files with custom merge drivers both changed, so the result is a conflict,
    // even though both drivers would have "merged" them silently.
    const merged = await git.run({
      cwd: repo,
      args: ["merge-tree", "--write-tree", "--name-only", "--no-messages", c1, c2],
    })
    expect(merged.code).toBe(1)
    const conflicted = merged.stdout
      .split("\n")
      .slice(1)
      .filter((l) => l !== "")
    expect(conflicted.toSorted()).toEqual(["src/shared.gm", "src/shared.m"])

    // A merge without a conflict, written as a commit and moved with the old value.
    const c1only = await git.run({ cwd: repo, args: ["merge-tree", "--write-tree", head, c1] })
    expect(c1only.code).toBe(0)
    const tree = c1only.stdout.split("\n")[0]!
    const commit = must(await git.out(repo, ["commit-tree", tree, "-p", head, "-p", c1, "-m", "merge w1"]))
    must(await git.out(repo, ["update-ref", "refs/c3code/team/merge", commit, ""]))
    must(await git.out(repo, ["merge-base", "--is-ancestor", head, commit]))

    // Moving a worktree's files to another commit (smudge, post-checkout).
    must(await git.out(w2, ["read-tree", "-u", "--reset", commit]))
    must(await git.out(w2, ["checkout", "--detach", "--force", c2]))
    must(await git.out(w2, ["clean", "-fdq"]))

    // Saving: a new branch that must not exist (reference-transaction would run).
    must(await git.out(repo, ["check-ref-format", "--branch", "c3code-result"]))
    must(await git.out(repo, ["update-ref", "refs/heads/c3code-result", commit, ""]))
    const again = await git.run({ cwd: repo, args: ["update-ref", "refs/heads/c3code-result", c1, ""] })
    expect(again.code).not.toBe(0)
    expect(must(await git.out(repo, ["rev-parse", "refs/heads/c3code-result"]))).toBe(commit)

    expect(trap.markers()).toEqual([])
    // Every call went through the runner, and every subcommand is on the list.
    const used = new Set(calls().map((c) => c.args[0]!))
    for (const sub of used) expect(ALLOWED.has(sub)).toBe(true)
    // The user's repository is as it was, apart from C3Code's refs and the new branch.
    expect(snapshotUserRepo(trap, (ref) => ref === "refs/heads/c3code-result")).toEqual(userBefore)
  })

  it("the traps are real: plain git runs them", () => {
    trap = makeTrapRepo()
    const w = join(trap.root, "plain-worktree")
    // The process filter exits 1, so plain git may give up half way; it still ran the traps.
    try {
      trap.userGit("worktree", "add", "--detach", w, "HEAD")
    } catch {
      // expected
    }
    expect(trap.markers()).toContain("repo-filter-smudge")
    expect(trap.markers()).toContain("repo-filter-process")
    // Without the failing long-running filters, so the commit gets as far as its hooks.
    trap.userGit(
      "-c",
      "filter.repoproc.process=",
      "-c",
      "filter.globalproc.process=",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "by the user",
    )
    expect(trap.markers()).toContain("repo-hook-pre-commit")
    expect(trap.markers()).toContain("repo-hook-reference-transaction")
  })
})

describe("the runner refuses before git starts", () => {
  it("logs nothing for a refused call", async () => {
    const root = mkdtempSync(join(tmpdir(), "m6-runner-"))
    try {
      const log = join(root, "log.jsonl")
      const git = makeGit({ workRoot: join(root, "work"), log })
      await expect(git.run({ cwd: root, args: ["push", "origin", "main"] })).rejects.toThrow(GitRefused)
      // Only the config listing ran, never the push.
      const lines = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []
      expect(lines.every((l) => !l.includes('"push"'))).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe("M6 2.3: every git call goes through the runner", () => {
  it("no other server file starts git", () => {
    const root = join(import.meta.dirname, "..", "src")
    const files: Array<string> = []
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name)
        if (statSync(path).isDirectory()) walk(path)
        else if (name.endsWith(".ts")) files.push(path)
      }
    }
    walk(root)
    expect(files.length).toBeGreaterThan(20)
    const starts = /(execFile|execFileSync|spawn|spawnSync|exec|execSync)\(\s*["'`]git["'`]/
    const offenders = files.filter(
      (f) => !f.endsWith(join("infra", "git", "runner.ts")) && starts.test(readFileSync(f, "utf8")),
    )
    expect(offenders).toEqual([])
    expect(starts.test(readFileSync(join(root, "infra", "git", "runner.ts"), "utf8"))).toBe(true)
  })
})
