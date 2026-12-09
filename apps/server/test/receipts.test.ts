/**
 * Whose request ids a receipt belongs to (src/TeamStore.ts). An agent that resumes its
 * session keeps its ids across launches. A Claude or Codex agent continues in a new
 * session after a stop (plan 4.4), does not remember its earlier ids, and may make up the
 * same one again, so each of its launches has its own.
 */
import * as Effect from "effect/Effect"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import type { Actor, Command, Provider } from "@c3code/contracts"
import { toolsForRole } from "../src/domain/index.ts"
import * as TeamStore from "../src/app/store/TeamStore.ts"
import { capabilitiesOf } from "../src/runtime/chat/adapters.ts"
import { get } from "./harness.ts"
import { plan, task } from "./harness.ts"

const dirs: Array<string> = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const user: Actor = { _tag: "User" }
const system: Actor = { _tag: "System" }

/** The lead proposes with id "req-1", is stopped and continued, then uses "req-1" again. */
const reuseAfterStop = (lead: Provider) => {
  const dir = mkdtempSync(join(tmpdir(), "receipts-test-"))
  dirs.push(dir)
  const program = Effect.gen(function* () {
    const store = yield* TeamStore.TeamStore
    const run = (actor: Actor, requestId: string | null, command: Command) =>
      store.execute("team", actor, requestId, command)
    const start = Effect.fnUntraced(function* (launchId: string, sessionId: string) {
      yield* run(system, null, { _tag: "BeginLaunch", agentId: "lead", launchId, tokenHash: `hash-${launchId}` })
      yield* run(system, null, { _tag: "RecordProcess", agentId: "lead", launchId, pid: 10, startTime: "t" })
      yield* run(system, null, {
        _tag: "RecordReady",
        agentId: "lead",
        launchId,
        sessionId,
        tools: toolsForRole("lead"),
        mcpVersion: "2025-06-18",
      })
      // Agent calls are accepted only during a turn.
      yield* run(system, null, { _tag: "BeginTurn", agentId: "lead", launchId, turnId: `turn-${launchId}` })
    })
    yield* run(user, "create", { _tag: "CreateTeam", goal: "g", lead })
    yield* start("one", "session-one")
    const first = { _tag: "Agent", agentId: "lead", launchId: "one" } as const
    yield* run(first, "req-1", { _tag: "ProposePlan", plan: plan([task("a")]) })
    yield* run(user, "stop", { _tag: "StopTeam" })
    yield* run(system, null, { _tag: "RecordEnd", agentId: "lead", launchId: "one", confirmed: true, detail: "" })
    yield* run(user, "resume", { _tag: "ResumeTeam" })
    // A resumed session reports its old id; a new session reports a new one.
    yield* start("two", lead === "sim-a" ? "session-one" : "session-two")
    const second = { ...first, launchId: "two" }
    return yield* Effect.result(run(second, "req-1", { _tag: "ProposePlan", plan: plan([task("b")]) }))
  })
  return Effect.runPromise(
    program.pipe(Effect.provide(TeamStore.layerSqlite(join(dir, "m1.db"), { capabilities: capabilitiesOf() }))),
  )
}

describe("request ids after a stop and continue", () => {
  it.each(["claude", "codex"] as const)("are new for a %s agent in a new session", async (lead) => {
    const result = await reuseAfterStop(lead)
    expect(result._tag).toBe("Success")
    expect(result._tag === "Success" ? result.success : null).toEqual({ version: 2 })
  })

  it("still belong to a simulated agent that resumes its session", async () => {
    const result = await reuseAfterStop("sim-a")
    expect(result._tag).toBe("Failure")
    expect(result._tag === "Failure" ? String(get(result.failure, "reason")) : "").toContain("already used")
  })
})
