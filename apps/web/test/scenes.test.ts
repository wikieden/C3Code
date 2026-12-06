import * as Schema from "effect/Schema"
import { describe, expect, it } from "vitest"
import { EventEntry, StrictParse, TeamSnapshot } from "@c3code/contracts"
import { SCENE_NAMES, TEAM, buildScene } from "../fixtures/scenes.ts"

/** Every scene must be a state M5 could be in, with data its contracts accept (M7 plan 2.1). */
describe("simulated scenes", () => {
  for (const name of SCENE_NAMES) {
    it(`${name}: builds through M5's rules and decodes strictly`, () => {
      const world = buildScene(name)
      for (const teamId of world.teamIds()) {
        Schema.decodeUnknownSync(TeamSnapshot, StrictParse)(world.snapshot(teamId))
        for (const { seq, event } of world.entries(teamId)) {
          Schema.decodeUnknownSync(EventEntry, StrictParse)({ seq, event })
        }
      }
    })
  }

  const team = (name: (typeof SCENE_NAMES)[number]) => buildScene(name).snapshot(TEAM).team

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
})
