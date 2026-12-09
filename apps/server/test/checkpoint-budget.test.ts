/**
 * The checkpoint budget (COMBINED-DESIGN 1.4, ARCHITECTURE-PLAN 11.2). A checkpoint is a
 * task's record: its worktree written as a commit, plus a fingerprint of its ignored files.
 *   - The fingerprint is optional and has a time budget. Past it, it is skipped, a
 *     "CheckpointSkipped" fact is recorded, and the flow goes on; nothing is retried.
 *   - The commit is required. If git takes longer than its limit, the record stops, the
 *     user is told why, and nothing is retried by itself.
 * A large-repository fixture (thousands of ignored files) with the real git runner, and
 * the real server with simulated agents.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { ignoredFingerprint, recordWorktree } from "../src/infra/git/record.ts"
import { makeGit } from "../src/infra/git/runner.ts"
import { plan, World } from "./harness.ts"
import { autoApprove, gitIn, gitTask, makeRepo, untilTeam, writes } from "./m6World.ts"

vi.setConfig({ testTimeout: 120_000 })

const dirs: Array<string> = []
const stops: Array<() => Promise<void>> = []
let world: World | undefined
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop()
  await world?.cleanup()
  world = undefined
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** A repository with a few tracked files and many ignored ones, like a build output folder. */
const largeRepo = (ignored: number) => {
  const repo = makeRepo(dirs)
  for (let folder = 0; folder < ignored / 500; folder++) {
    const dir = join(repo, "build", `part-${folder}`)
    mkdirSync(dir, { recursive: true })
    for (let i = 0; i < 500; i++) writeFileSync(join(dir, `out-${i}.o`), `${folder}-${i}\n`)
  }
  writeFileSync(join(repo, ".gitignore"), "*.log\nbuild/\n")
  gitIn(repo, "add", ".gitignore")
  gitIn(repo, "commit", "-q", "-m", "ignore build output")
  return repo
}

const runner = (timeout?: number) => {
  const work = mkdtempSync(join(tmpdir(), "budget-work-"))
  dirs.push(work)
  return {
    git: makeGit({ workRoot: work, ...(timeout === undefined ? {} : { timeout }) }),
    scratch: join(work, "index"),
  }
}

describe("the ignored files' fingerprint has a time budget", () => {
  it("covers every ignored file within the budget, and skips them all past it", async () => {
    const repo = largeRepo(5000)
    const { git } = runner()
    const full = await ignoredFingerprint(git, repo, 60_000)
    expect(full).toMatchObject({ complete: true, skipped: null })
    expect(full!.hash).toMatch(/^[0-9a-f]{64}$/)
    // A budget far too small for this repository: skipped, not failed and not retried.
    expect(await ignoredFingerprint(git, repo, 1)).toEqual({ hash: "", complete: false, skipped: "over-budget" })
  })
})

/** Options for recording a worktree in these tests. */
const options = (scratch: string, parent: string) => ({
  parents: [parent],
  message: "C3Code: test record",
  exclude: [],
  author: { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid" },
  scratch,
})

describe("recording the worktree as a commit", () => {
  it("says it timed out, rather than that it failed, when git takes longer than its limit", async () => {
    const repo = largeRepo(500)
    const head = gitIn(repo, "rev-parse", "HEAD")
    const quick = runner(1)
    expect(await recordWorktree(quick.git, repo, options(quick.scratch, head))).toBe("timeout")
    const usual = runner()
    const made = await recordWorktree(usual.git, repo, options(usual.scratch, head))
    expect(made).toMatchObject({ commit: expect.stringMatching(/^[0-9a-f]{40}$/) })
  })
})

describe("a checkpoint past its budget in a real team", () => {
  it("records that the fingerprint was skipped, and the task is still merged", async () => {
    const repo = makeRepo(dirs)
    const w = (world = new World({
      plan: plan([gitTask("api")]),
      behavior: { api: writes({ "src/api/a.txt": "by api\n" }) },
      lifetimeMs: 120_000,
    }))
    await w.start({ access: "worker-tools", repo, checkpointBudgetMs: 1 })
    const approver = autoApprove(w)
    stops.push(approver.stop)
    expect((await w.begin()).status).toBe(200)
    const merged = await untilTeam(w, "the merged result", (t) => (t.git?.merge.commit != null ? t : null))
    const record = merged.git!.tasks.api!.record!
    expect([record.ignoredComplete, record.ignoredHash]).toEqual([false, ""])
    expect(gitIn(repo, "show", `${merged.git!.merge.commit}:src/api/a.txt`)).toBe("by api")
    const facts = (await w.read()).events.filter((e) => e._tag === "CheckpointSkipped")
    expect(facts).toEqual([
      { _tag: "CheckpointSkipped", taskId: "api", attempt: 0, stage: "record", reason: "over-budget" },
    ])
    expect(merged.git!.blocked).toBeNull()
  })
})
