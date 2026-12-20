import * as Schema from "effect/Schema"
import { describe, expect, it } from "vitest"
import { ChangesView, EventEntry, StrictParse, TeamSnapshot } from "@c3code/contracts"
import { SCENE_NAMES, TEAM, buildScene } from "../fixtures/scenes.ts"

/** Every scene must be a state the server could be in, with data its contracts accept (M7 plan 2.1). */
const team = (name: (typeof SCENE_NAMES)[number]) => buildScene(name).snapshot(TEAM).team

describe("simulated scenes", () => {
  for (const name of SCENE_NAMES) {
    it(`${name}: builds through the server's rules and decodes strictly`, () => {
      const world = buildScene(name)
      for (const teamId of world.teamIds()) {
        Schema.decodeUnknownSync(TeamSnapshot, StrictParse)(world.snapshot(teamId))
        for (const entry of world.entries(teamId)) Schema.decodeUnknownSync(EventEntry, StrictParse)(entry)
        const changes = world.changes(teamId)
        if (changes !== null) Schema.decodeUnknownSync(ChangesView, StrictParse)(changes)
      }
    })
  }

  it("plan: a plan waits for the user and no worker exists yet", () => {
    const t = team("plan")
    expect(t.pending?.version).toBe(1)
    expect(Object.keys(t.agents)).toEqual(["lead"])
  })

  it("needs: one approval and one question wait for the user", () => {
    const t = team("needs")
    expect(t.approvals.filter((a) => a.state === "pending")).toHaveLength(1)
    expect(t.questions.filter((q) => q.status === "user")).toHaveLength(1)
  })

  it("working: both workers are in a turn", () => {
    const t = team("working")
    expect(t.agents["w-backend"]?.turn?.phase).toBe("active")
    expect(t.agents["w-tests"]?.turn?.phase).toBe("active")
  })

  it("stopped / stopping / stop-unknown / interrupted / fault", () => {
    expect(team("stopped").status).toBe("stopped")
    expect(team("stopping").status).toBe("stopping")
    const unknown = team("stop-unknown")
    expect(unknown.status).toBe("stopping")
    expect(Object.values(unknown.agents).some((a) => a.process === "unknown")).toBe(true)
    const interrupted = team("interrupted")
    expect(interrupted.status).toBe("interrupted")
    expect(interrupted.agents["w-backend"]?.process).toBe("unknown")
    expect(team("fault").faults[0]?.reason).toBe("forbidden-action")
  })

  it("ready: results and a review; review: the reviewer is working", () => {
    const ready = team("ready")
    expect(Object.keys(ready.results).toSorted()).toEqual(["backend", "tests"])
    expect(ready.review?.verdict).toBe("no-issues")
    expect(team("review").agents.reviewer?.turn).not.toBeNull()
  })

  it("failed, waiting-lead, unapproved, outside", () => {
    expect(team("failed").agents["w-tests"]?.paused).toBe("failed")
    expect(team("waiting-lead").questions[0]?.status).toBe("lead")
    expect(team("unapproved").unapproved).toHaveLength(1)
    expect(team("outside").scopes.tests?.outside).toEqual(["package.json"])
  })

  it("M6: repository checks, merging, conflicts, review and saving", () => {
    expect(team("plan").git?.inspection?.warnings).toEqual([])
    expect(team("plan-dirty").git?.inspection?.warnings.map((w) => w.kind)).toEqual([
      "uncommitted-changes",
      "shallow-clone",
    ])
    expect(team("plan-refused").git?.inspection?.refused).toContain("no commit")
    const ready = team("ready").git!
    expect(ready.merge.entries.map((e) => e.taskId)).toEqual(["backend", "tests"])
    expect(ready.review?.status).toBe("current")
    expect(ready.review?.commit).toBe(ready.merge.commit)
    const conflict = team("conflict").git!.merge.conflict!
    expect(conflict).toMatchObject({ taskId: "tests", by: null, files: ["src/auth/login.ts"] })
    expect(conflict.proposal).not.toBeNull()
    const waiting = team("conflict-waiting")
    expect(waiting.git!.merge.conflict).toMatchObject({ by: null, proposal: null })
    expect(waiting.agents.lead!.turn).not.toBeNull()
    expect(team("conflict-markers").git!.merge.conflict).toMatchObject({ request: 1, markers: ["src/auth/login.ts"] })
    expect(team("conflict-user").git!.merge.conflict).toMatchObject({ by: "user", path: expect.any(String) })
    expect(team("review-stale").git!.review?.status).toBe("stale")
    expect(team("review-stale").git!.reworks).toBe(1)
    expect(team("outside").git!.tasks.tests?.record?.outside).toEqual(["package.json"])
    expect(team("unconfirmed").git!.tasks.backend?.record?.unapproved?.files).toEqual(["src/auth/session.ts"])
    expect(team("blocked").git!.blocked?.operation).toBe("save")
    expect(team("saved").git!.save).toMatchObject({ status: "saved", branch: "c3code/login-limit" })
    expect(team("save-failed").git!.save).toMatchObject({ status: "failed", branch: "main" })
  })

  it("M6: the conflict resolved either way ends in a merged result", () => {
    for (const by of ["agent", "user"] as const) {
      const world = buildScene("conflict")
      const run = (command: Parameters<typeof world.user>[0]["command"]) => {
        const outcome = world.user({ teamId: TEAM, requestId: `${by}-${command._tag}`, command })
        if (!outcome.ok) throw new Error(outcome.reason)
        world.runUntilIdle()
      }
      run({ _tag: "ResolveConflict", by })
      if (by === "user") run({ _tag: "MarkResolved" })
      const git = world.snapshot(TEAM).team.git!
      expect(git.merge.conflict).toBeNull()
      expect(git.merge.entries.map((e) => e.taskId)).toEqual(["backend", "tests"])
      expect(git.reworks).toBe(by === "agent" ? 1 : 0)
      expect(git.review?.status).toBe("current")
    }
  })

  it("M7: one agent stopped while the team goes on", () => {
    const t = team("agent-stopped")
    expect(t.status).toBe("active")
    expect(t.agents["w-backend"]).toMatchObject({ process: "stopped", stopRequested: true })
    expect(t.agents["w-tests"]?.process).toBe("running")
  })
})
