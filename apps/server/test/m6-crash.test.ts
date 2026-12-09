/**
 * M6 pass criterion 11 (decision 9): the server is killed right after each new kind of Git
 * intent is marked started. After the restart, a step that changes only C3Code's own
 * worktrees and refs is carried out again, once; FinishLaunch follows M5's rule (retired,
 * R3); a save is never redone by itself: it waits for the user's decision (R3), and a branch
 * it may have written is recognized, not written twice or overwritten. Nothing is merged twice, and no half-written ref is left.
 * (CheckScope, which records a delivery, is in crash.test.ts.)
 */
import { existsSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { Intent, Plan } from "@c3code/contracts"
import type { Script } from "../sim/script.ts"
import { plan, World } from "./harness.ts"
import { autoApprove, gitIn, gitTask, makeRepo, untilTeam, writes } from "./m6World.ts"

vi.setConfig({ testTimeout: 120_000 })

let world: World | undefined
const dirs: Array<string> = []
const stops: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop()
  await world?.cleanup()
  world = undefined
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const outbox = (w: World) => {
  const db = new DatabaseSync(w.dbPath, { readOnly: true })
  try {
    return (
      db.prepare("SELECT payload, status FROM outbox ORDER BY id").all() as Array<{ payload: string; status: string }>
    ).map((row) => ({ intent: JSON.parse(row.payload) as Intent, status: row.status }))
  } finally {
    db.close()
  }
}

const count = async (w: World, tag: string) => (await w.read()).events.filter((e) => e._tag === tag).length

interface Setup {
  readonly tasks: Plan["tasks"]
  readonly reviewer?: Plan["reviewer"]
  readonly behavior?: Script["behavior"]
}

/**
 * Runs the team with the crash point set, `drive` takes it to the intent, then the server is
 * started again without it. Returns the outbox entries of that intent after the restart.
 */
const crashAt = async (intent: Intent["_tag"], role: string, setup: Setup, drive: (w: World) => Promise<unknown>) => {
  const repo = makeRepo(dirs)
  const w = (world = new World({
    plan: plan(setup.tasks, setup.reviewer ?? null),
    behavior: setup.behavior ?? {},
    lifetimeMs: 120_000,
  }))
  const settings = { access: "worker-tools", repo } as const
  await w.start({ ...settings, crashAt: `intent:${intent}:${role}` })
  const approver = autoApprove(w)
  stops.push(approver.stop)
  await drive(w).catch(() => null)
  expect(await w.serverExit()).toBe("SIGKILL")
  await approver.stop()
  const started = outbox(w).filter((e) => e.status === "started")
  expect(started.map((e) => e.intent._tag)).toEqual([intent])
  await w.start(settings)
  const again = autoApprove(w)
  stops.push(again.stop)
  return { repo, w, entries: () => outbox(w).filter((e) => e.intent._tag === intent) }
}

const mergedOnce = async (w: World, repo: string) => {
  const team = await untilTeam(w, "the merged result", (t) => (t.git?.merge.commit != null ? t : null))
  expect(gitIn(repo, "rev-parse", "refs/c3code/team/merge")).toBe(team.git!.merge.commit)
  return team
}

const oneTask: Setup = { tasks: [gitTask("api")], behavior: { api: writes({ "src/api/a.txt": "by api\n" }) } }

const conflicting: Setup = {
  tasks: [gitTask("api", "sim-b", ["src"]), gitTask("web", "sim-b", ["src"])],
  behavior: {
    api: writes({ "src/shared.txt": "one\nAPI\nthree\n" }),
    web: writes({ "src/shared.txt": "one\nWEB\nthree\n" }),
  },
}

const until = (what: string, check: Parameters<typeof untilTeam>[2]) => (w: World) => untilTeam(w, what, check)

describe("M6 criterion 11: a crash after a Git intent has begun", () => {
  it("InspectRepo: the repository is read again, once", async () => {
    const { w, entries } = await crashAt("InspectRepo", "lead", oneTask, async (live) => {
      await live.user({ _tag: "CreateTeam", goal: "build", lead: "sim-a" })
      await until("the crash", () => false)(live)
    })
    await untilTeam(w, "the inspection", (t) => t.git?.inspection ?? null)
    expect(await count(w, "RepoInspected")).toBe(1)
    expect(entries().map((e) => e.status)).toEqual(["done"])
  })

  it("FinishLaunch: retired, as M5's agent steps are (R3); nothing is recorded by itself", async () => {
    const { w, entries } = await crashAt("FinishLaunch", "worker", oneTask, async (live) => {
      await live.begin()
      await until("the crash", () => false)(live)
    })
    expect(entries().map((e) => e.status)).toContain("retired")
    const team = await w.team()
    expect(team.git!.tasks.api?.record ?? null).toBeNull()
    expect(team.effects).toEqual([])
  })

  it("MergeTasks: merged once, and C3Code's ref is the merged result", async () => {
    const { w, repo } = await crashAt("MergeTasks", "lead", oneTask, async (live) => {
      await live.begin()
      await until("the crash", () => false)(live)
    })
    await mergedOnce(w, repo)
    expect(await count(w, "MergeRecorded")).toBe(1)
  })

  it("PrepareRework: the worker's worktree is prepared again, once, and the conflict rework goes on", async () => {
    const setup: Setup = {
      ...conflicting,
      behavior: {
        lead: { proposeResolution: "Keep both lines." },
        api: { ...conflicting.behavior!.api, rework: [] },
        web: { ...conflicting.behavior!.web, rework: [] },
      },
    }
    const { w } = await crashAt("PrepareRework", "worker", setup, async (live) => {
      await live.begin()
      await until("the proposal", (t) => t.git?.merge.conflict?.proposal ?? null)(live)
      await live.user({ _tag: "ResolveConflict", by: "agent" })
      await until("the crash", () => false)(live)
    })
    const team = await untilTeam(w, "the prepared rework", (t) =>
      Object.values(t.git?.tasks ?? {}).some((task) => task.attempt === 1 && task.prepare === null) ? t : null,
    )
    expect(await count(w, "ReworkPrepared")).toBe(1)
    expect(team.git!.reworks).toBe(1)
  })

  it("PrepareConflict: the conflict worktree is made once", async () => {
    const { w } = await crashAt("PrepareConflict", "lead", conflicting, async (live) => {
      await live.begin()
      await until("the conflict", (t) => t.git?.merge.conflict ?? null)(live)
      await live.user({ _tag: "ResolveConflict", by: "user" })
      await until("the crash", () => false)(live)
    })
    const path = await untilTeam(w, "the conflict worktree", (t) => t.git?.merge.conflict?.path ?? null)
    expect(existsSync(join(path, "src", "shared.txt"))).toBe(true)
    expect(await count(w, "ConflictWorktreeCreated")).toBe(1)
  })

  it("RecordResolution: the user's resolution is recorded once and merged once", async () => {
    const { w, repo } = await crashAt("RecordResolution", "lead", conflicting, async (live) => {
      await live.begin()
      await until("the conflict", (t) => t.git?.merge.conflict ?? null)(live)
      await live.user({ _tag: "ResolveConflict", by: "user" })
      const path = await untilTeam(live, "the conflict worktree", (t) => t.git?.merge.conflict?.path ?? null)
      writeFileSync(join(path, "src", "shared.txt"), "one\nAPI and WEB\nthree\n")
      await live.user({ _tag: "MarkResolved" })
      await until("the crash", () => false)(live)
    })
    const team = await untilTeam(w, "the merged result", (t) =>
      t.git?.merge.conflict === null && t.git.merge.entries.length === 2 ? t : null,
    )
    expect(gitIn(repo, "rev-parse", "refs/c3code/team/merge")).toBe(team.git!.merge.commit)
    expect(await count(w, "ConflictResolved")).toBe(1)
  })

  it("PrepareReview: the review worktree is made once", async () => {
    const { w } = await crashAt("PrepareReview", "reviewer", { ...oneTask, reviewer: "sim-a" }, async (live) => {
      await live.begin()
      await until("the crash", () => false)(live)
    })
    const team = await untilTeam(w, "the review worktree", (t) => (t.git?.review != null ? t : null))
    expect(existsSync(team.git!.review!.path)).toBe(true)
    expect(gitIn(team.git!.review!.path, "rev-parse", "HEAD")).toBe(team.git!.review!.commit)
    expect(await count(w, "ReviewWorktreeCreated")).toBe(1)
  })

  it("CheckReview: the review is checked once", async () => {
    const { w } = await crashAt("CheckReview", "reviewer", { ...oneTask, reviewer: "sim-a" }, async (live) => {
      await live.begin()
      await until("the crash", () => false)(live)
    })
    await untilTeam(w, "the checked review", (t) => (t.git?.review?.status === "current" ? t : null))
    expect(await count(w, "ReviewChecked")).toBe(1)
  })

  it("SaveBranch: not redone by itself; the user's redo writes the branch once, or recognizes it (R3)", async () => {
    let newFiles: ReadonlyArray<string> = []
    const { w, repo, entries } = await crashAt("SaveBranch", "lead", oneTask, async (live) => {
      await live.begin()
      const team = await untilTeam(live, "the merged result", (t) => (t.git?.merge.commit != null ? t : null))
      newFiles = team.git!.merge.newFiles
      await live.user({ _tag: "SaveResult", branch: "saved", newFiles })
      await until("the crash", () => false)(live)
    })
    expect(entries().map((e) => e.status)).toEqual(["uncertain"])
    const team = await untilTeam(w, "the uncertain save", (t) => (t.git?.save?.status === "uncertain" ? t : null))
    expect(() => gitIn(repo, "rev-parse", "--verify", "--quiet", "refs/heads/saved")).toThrow()
    // It waits for the user's decision, and meanwhile the result cannot be saved.
    expect(team.effects.map((e) => [e.intent._tag, e.state])).toEqual([["SaveBranch", "uncertain"]])
    expect((await w.user({ _tag: "SaveResult", branch: "saved", newFiles })).status).toBe(409)

    // As if the crash had come just after the branch was written: redoing it recognizes it.
    gitIn(repo, "update-ref", "refs/heads/saved", team.git!.merge.commit!, "")
    const effectId = team.effects[0]!.id
    expect((await w.user({ _tag: "SettleEffect", effectId, choice: "redo" })).status).toBe(200)
    const saved = await untilTeam(w, "the save", (t) => (t.git?.save?.status === "saved" ? t.git.save : null))
    expect(saved.commit).toBe(team.git!.merge.commit)
    expect(gitIn(repo, "rev-parse", "refs/heads/saved")).toBe(team.git!.merge.commit)
    expect((await w.team()).effects).toEqual([])
    expect(entries().map((e) => e.status)).toEqual(["uncertain", "done"])
  })
})
