/**
 * M6 pass criterion 1 (plan 2.2, section 4 step 4): the start commit, the warnings the user
 * must acknowledge, and C3Code's own worktrees and refs. Simulated agents, real git.
 */
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { plan, task, World } from "./harness.ts"

let world: World | undefined
const dirs: Array<string> = []
afterEach(async () => {
  await world?.cleanup()
  world = undefined
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const gitIn = (cwd: string, ...args: Array<string>) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      PATH: process.env.PATH ?? "",
      HOME: cwd,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@example.invalid",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@example.invalid",
    },
  }).trim()

/** A repository with one commit. `dirty` leaves an unsaved change and a new file. */
const makeRepo = (options: { readonly dirty?: boolean; readonly commit?: boolean } = {}) => {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), "m6-start-")))
  dirs.push(repo)
  mkdirSync(join(repo, "src", "api"), { recursive: true })
  writeFileSync(join(repo, "src", "api", "a.txt"), "committed\n")
  gitIn(repo, "init", "-q", "-b", "main")
  if (options.commit !== false) {
    gitIn(repo, "add", ".")
    gitIn(repo, "commit", "-q", "-m", "start")
  }
  if (options.dirty === true) {
    writeFileSync(join(repo, "src", "api", "a.txt"), "the user's unsaved change\n")
    writeFileSync(join(repo, "src", "api", "new.txt"), "the user's new file\n")
  }
  return repo
}

const startWorld = async (repo: string, tasks = [task("api")]) => {
  world = new World({ plan: plan(tasks), behavior: {} })
  await world.start({ access: "worker-tools", repo })
  await world.user({ _tag: "CreateTeam", goal: "build", lead: "sim-a" })
  return world.untilTeam(
    "the inspection",
    (t) => t.pending !== null && t.git !== null && t.git.inspection?.version === t.pending.version,
  )
}

const decide = (version: number, acknowledged?: ReadonlyArray<string>) =>
  world!.user({
    _tag: "DecidePlan",
    version,
    approve: true,
    note: null,
    ...(acknowledged === undefined ? {} : { acknowledged }),
  } as never)

describe("M6 criterion 1: the start commit", () => {
  it("makes no worktree before approval; every worktree starts from the HEAD approved, unaffected by later commits and unsaved changes", async () => {
    const repo = makeRepo({ dirty: true })
    const head = gitIn(repo, "rev-parse", "HEAD")
    const team = await startWorld(repo)
    expect(team.git!.inspection!.head).toBe(head)
    expect(team.git!.base).toBeNull()
    expect(existsSync(join(world!.workRoot, "team", "w-api"))).toBe(false)
    expect(team.git!.inspection!.warnings.map((w) => w.kind)).toEqual(["uncommitted-changes"])

    // Without acknowledging the warning, the plan cannot be approved.
    const refused = await decide(team.pending!.version)
    expect(refused.status).toBe(409)
    expect(refused.body.rejected).toMatch(/acknowledge/)
    expect((await decide(team.pending!.version, ["uncommitted-changes"])).status).toBe(200)
    const approved = await world!.untilTeam("the start commit", (t) => t.git?.base != null)
    expect(approved.git!.base).toBe(head)

    // The user commits after approving: the worktree still starts from the approved commit.
    gitIn(repo, "commit", "-q", "-am", "the user's own commit")
    expect(gitIn(repo, "rev-parse", "HEAD")).not.toBe(head)
    const done = await world!.untilTeam("the delivery", (t) => t.results.api !== undefined)
    const path = done.worktrees["w-api"]!.path
    expect(done.worktrees["w-api"]!.base).toBe(head)
    expect(gitIn(path, "rev-parse", "HEAD")).toBe(head)
    expect(readFileSync(join(path, "src", "api", "a.txt"), "utf8")).toBe("committed\n")
    expect(existsSync(join(path, "src", "api", "new.txt"))).toBe(false)
    // Decision 7: detached, and C3Code's ref keeps the start commit.
    expect(gitIn(path, "rev-parse", "--abbrev-ref", "HEAD")).toBe("HEAD")
    expect(gitIn(repo, "rev-parse", "refs/c3code/team/base")).toBe(head)
    expect(gitIn(repo, "for-each-ref", "refs/heads", "--format=%(refname)")).toBe("refs/heads/main")
  })

  it("warns about overlapping scopes", async () => {
    const team = await startWorld(makeRepo(), [task("api"), { ...task("web"), scope: ["src/api/web"] }])
    expect(team.git!.inspection!.warnings.map((w) => w.kind)).toEqual(["overlapping-scopes"])
    expect((await decide(team.pending!.version)).status).toBe(409)
    expect((await decide(team.pending!.version, ["overlapping-scopes"])).status).toBe(200)
  })

  it("approves a clean repository with no warnings to acknowledge", async () => {
    const team = await startWorld(makeRepo())
    expect(team.git!.inspection!.warnings).toEqual([])
    expect((await decide(team.pending!.version)).status).toBe(200)
  })

  it("refuses a repository without a commit, and a bare repository", async () => {
    const empty = await startWorld(makeRepo({ commit: false }))
    expect(empty.git!.inspection!.refused).toMatch(/no commit/)
    expect((await decide(empty.pending!.version)).body.rejected).toMatch(/cannot be used/)
    await world!.cleanup()

    const bare = realpathSync(mkdtempSync(join(tmpdir(), "m6-bare-")))
    dirs.push(bare)
    gitIn(bare, "init", "-q", "--bare")
    const team = await startWorld(bare)
    expect(team.git!.inspection!.refused).toMatch(/bare/)
  })
})
