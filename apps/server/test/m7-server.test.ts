/**
 * M7 plan 3.2 and 3.4 on a running server with simulated agents: when each event was
 * committed, a database from before M7, and what ListProviders declares beyond capabilities.
 */
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { DatabaseSync } from "node:sqlite"
import { afterEach, describe, expect, it } from "vitest"
import { LATEST_VERSION } from "../src/app/store/migrations.ts"
import { listedProviders } from "../src/runtime/providers/index.ts"
import { isAlive, plan, task, World } from "./harness.ts"
import { rpcClient } from "./rpcClient.ts"

let world: World | null = null
afterEach(async () => {
  await world?.cleanup()
  world = null
})

const rawEvents = async (w: World) => {
  const response = await fetch(w.url("/user/teams/team"), { headers: { authorization: `Bearer ${w.userToken}` } })
  const body = (await response.json()) as { events: ReadonlyArray<{ seq: number; at: string | null }> }
  return body.events
}

describe("M7 3.2: event times", () => {
  it("gives every event the time the server committed it, and reads a database from before M7", async () => {
    const w = (world = new World({ plan: plan([task("api")], "sim-a") }))
    const before = Date.now()
    await w.start()
    await w.begin()
    await w.untilTeam("the review", (t) => t.review !== null)
    const events = await rawEvents(w)
    expect(events.length).toBeGreaterThan(5)
    for (const e of events) {
      expect(e.at).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/)
      expect(Date.parse(e.at!)).toBeGreaterThanOrEqual(before - 1000)
    }
    // Times never go backwards along the log.
    const times = events.map((e) => Date.parse(e.at!))
    expect(times).toEqual(times.toSorted((a, b) => a - b))

    // The same over the WebSocket RPC.
    const watched = await Effect.runPromise(
      Effect.gen(function* () {
        const client = yield* rpcClient(w.port, w.userToken)
        const { seq } = yield* client.GetTeam({ teamId: "team" })
        const entries: Array<{ seq: number; at: string | null }> = []
        yield* client.WatchTeam({ teamId: "team", afterSeq: 0 }).pipe(
          Stream.take(seq),
          Stream.runForEach((entry) => Effect.sync(() => entries.push(entry))),
        )
        return entries
      }).pipe(Effect.scoped),
    )
    // The team goes on after the review starts, so the watch may see events the first read did
    // not (M8: failed twice on one more event). Every event both saw has the same time.
    expect(watched.length).toBeGreaterThanOrEqual(events.length)
    expect(watched.slice(0, events.length).map((e) => [e.seq, e.at])).toEqual(events.map((e) => [e.seq, e.at]))

    // A database written before M7 has no times: it is upgraded, and its events show none.
    await w.user({ _tag: "StopTeam" })
    await w.untilTeam("the stop", (t) => t.status === "stopped")
    await w.killServer()
    const db = new DatabaseSync(w.dbPath)
    // Undo version 3 (R1, R2), then version 2.
    db.exec(`DROP TABLE late_writes;
      ALTER TABLE outbox DROP COLUMN attempt_count;
      ALTER TABLE outbox DROP COLUMN last_error;
      ALTER TABLE outbox DROP COLUMN available_at;
      UPDATE projections SET team = json_remove(team, '$.effects');
      UPDATE events SET payload = json_remove(payload, '$.unread');`)
    db.exec("ALTER TABLE events DROP COLUMN at")
    db.exec("PRAGMA user_version = 1")
    db.close()
    await w.start()
    const upgraded = await rawEvents(w)
    expect(upgraded.length).toBeGreaterThan(events.length)
    expect(upgraded.every((e) => e.at === null)).toBe(true)
    const check = new DatabaseSync(w.dbPath, { readOnly: true })
    expect((check.prepare("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(LATEST_VERSION)
    check.close()
  }, 60_000)
})

describe("M7 3.4: what each provider declares besides its capabilities", () => {
  it("lists notices as fixed codes, and why an agent cannot be used", async () => {
    const w = (world = new World({ plan: plan([task("api")], "sim-a") }))
    // dsh configured with a program that fails its checks before starting.
    await w.start({ extraProviders: { dsh: { command: "/usr/bin/false", args: [] } } })
    const providers = await Effect.runPromise(
      Effect.gen(function* () {
        const client = yield* rpcClient(w.port, w.userToken)
        return yield* client.ListProviders({})
      }).pipe(Effect.scoped),
    )
    const by = Object.fromEntries(providers.map((p) => [p.provider, p]))
    expect(by["sim-a"]).toMatchObject({ available: true, notices: [], unavailableReason: null })
    expect(by.claude).toMatchObject({ available: false, notices: [], unavailableReason: "not-configured" })
    expect(by.codex).toMatchObject({ available: false, notices: [], unavailableReason: "not-configured" })
    expect(by.dsh).toMatchObject({
      available: false,
      notices: ["cooperative-gate", "network-not-sandboxed", "every-action-asks", "content-to-deepseek"],
      unavailableReason: "safeguard-missing",
    })
  }, 30_000)

  it("lists every real agent, and a simulated one only when it is configured", () => {
    expect(listedProviders(["claude"])).toEqual(["claude", "codex", "dsh"])
    expect(listedProviders(["claude", "sim-b"])).toEqual(["sim-b", "claude", "codex", "dsh"])
  })
})

describe("M7 3.3: stopping one agent on a running server", () => {
  it("stops one worker's processes while the team and the other worker carry on, then continues it", async () => {
    const w = (world = new World({
      plan: plan([task("api"), task("ui")], null),
      behavior: { api: { hang: true }, ui: { hang: true } },
    }))
    await w.start()
    await w.begin()
    const running = await w.untilTeam("both workers in a turn", (t) =>
      ["w-api", "w-ui"].every((id) => t.agents[id]?.process === "running" && t.agents[id]?.turn !== null),
    )
    const pid = running.agents["w-api"]!.pid!
    expect((await w.user({ _tag: "StopAgent", agentId: "w-api" })).status).toBe(200)
    const stopped = await w.untilTeam("w-api stopped", (t) => t.agents["w-api"]?.process === "stopped")
    expect(stopped.status).toBe("active")
    expect(stopped.agents["w-ui"]?.process).toBe("running")
    expect(stopped.agents.lead?.process).toBe("running")
    expect(await isAlive(pid)).toBe(false)
    // The user continues the task: a new launch of that worker.
    expect((await w.user({ _tag: "ResumeTeam" })).status).toBe(200)
    const again = await w.untilTeam("w-api running again", (t) => t.agents["w-api"]?.process === "running")
    expect(again.agents["w-api"]?.stopRequested).toBe(false)
    expect(again.agents["w-api"]?.pid).not.toBe(pid)
  }, 60_000)
})
