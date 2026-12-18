/**
 * ARCHITECTURE-PLAN steps R1–R3 (rules 1–3 of section 2.1, and sections 11 and 12):
 *   R1  a write that names an earlier launch (an earlier process) or a turn that has ended
 *       is refused in the transaction that would save it, and recorded as late;
 *   R2  the database layout changes by a migration, after a copy of the database; each
 *       step's attempts, last error and next try are saved; a step that is safe to do again
 *       is tried again up to the limit, then waits for the user; a step whose start cannot
 *       be saved does not happen, and the error is logged;
 *   R3  after a restart, steps bound to a launch are retired, never replayed; a step whose
 *       result is unknown waits for the user's decision, and does not count meanwhile.
 * Rules in core, the store with SQLite, and the real server with simulated agents and git.
 */
import * as Effect from "effect/Effect"
import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { Actor, Command, Intent } from "@c3code/contracts"
import { decide, emptyTeam, evolve, type Team, toolsForRole } from "@c3code/core"
import * as TeamStore from "../src/app/store/TeamStore.ts"
import { LATEST_VERSION } from "../src/app/store/migrations.ts"
import { capabilitiesOf } from "../src/runtime/providers/index.ts"
import { get, pause, plan, task, World } from "./harness.ts"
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

const user: Actor = { _tag: "User" }
const system: Actor = { _tag: "System" }
const context = { capabilities: capabilitiesOf() }

const apply = (team: Team, actor: Actor, command: Command) => {
  const decision = decide(team, actor, command, context)
  if (decision._tag === "Rejected") throw new Error(decision.reason)
  return decision.events.reduce(evolve, team)
}

/** The lead, ready and in its first turn. */
const inTurn = (() => {
  const launchId = "launch-lead"
  let team = apply(emptyTeam, user, { _tag: "CreateTeam", goal: "g", lead: "sim-a" })
  team = apply(team, system, { _tag: "BeginLaunch", agentId: "lead", launchId, tokenHash: "h" })
  team = apply(team, system, { _tag: "RecordProcess", agentId: "lead", launchId, pid: 10, startTime: "t" })
  team = apply(team, system, {
    _tag: "RecordReady",
    agentId: "lead",
    launchId,
    sessionId: "s",
    tools: toolsForRole("lead"),
    mcpVersion: "2025-06-18",
  })
  return apply(team, system, { _tag: "BeginTurn", agentId: "lead", launchId, turnId: "t1" })
})()

/** Why a command is refused, and whether as late (R1). */
const late = (team: Team, actor: Actor, command: Command) => {
  const decision = decide(team, actor, command, context)
  return decision._tag === "Rejected" ? [decision.reason, decision.late === true] : "accepted"
}

describe("R1 in the rules: late writes are marked", () => {
  it("an ended turn, an earlier launch and an ended session are late; other refusals are not", () => {
    const turn = { agentId: "lead", launchId: "launch-lead", turnId: "t1" } as const
    const end: Command = { _tag: "TurnEnded", ...turn, providerTurnId: "p1", outcome: "completed" }
    const ended = apply(inTurn, system, end)
    expect(late(ended, system, end)).toEqual(["this is not the current turn", true])
    expect(late(inTurn, system, { ...end, launchId: "old" })).toEqual(["this is an earlier launch", true])
    const old: Actor = { _tag: "Agent", agentId: "lead", launchId: "old" }
    expect(late(inTurn, old, { _tag: "ProposePlan", plan: plan([task("a")]) })).toEqual([
      "this agent session is no longer active",
      true,
    ])
    const ready: Command = {
      _tag: "RecordReady",
      agentId: "lead",
      launchId: "launch-lead",
      sessionId: "s",
      tools: toolsForRole("lead"),
      mcpVersion: "2025-06-18",
    }
    expect(late(inTurn, system, ready)).toEqual(["this agent is already ready", false])
  })
})

describe("R2, R3 in the rules: a held step waits for the user", () => {
  const merge: Intent = { _tag: "MergeTasks" }
  const held = apply(inTurn, system, {
    _tag: "RecordEffect",
    effectId: 7,
    intent: merge,
    state: "failed",
    detail: "Error: no",
    attempts: 3,
  })

  it("is listed once, with what C3Code knows", () => {
    expect(held.effects).toEqual([{ id: 7, intent: merge, state: "failed", detail: "Error: no", attempts: 3 }])
    const again = decide(
      held,
      system,
      { _tag: "RecordEffect", effectId: 7, intent: merge, state: "failed", detail: null, attempts: 3 },
      context,
    )
    expect(again._tag === "Accepted" ? again.events : null).toEqual([])
  })

  it("redo puts the same step in the outbox again; done and give up only close it", () => {
    const settle = (choice: "redo" | "done" | "abandon") =>
      decide(held, user, { _tag: "SettleEffect", effectId: 7, choice }, context)
    for (const choice of ["redo", "done", "abandon"] as const) {
      const decision = settle(choice)
      if (decision._tag !== "Accepted") throw new Error(decision.reason)
      expect(decision.events).toEqual([{ _tag: "EffectSettled", effectId: 7, choice }])
      expect(decision.intents).toEqual(choice === "redo" ? [merge] : [])
      expect(decision.events.reduce(evolve, held).effects).toEqual([])
    }
    const unknown = decide(held, user, { _tag: "SettleEffect", effectId: 8, choice: "done" }, context)
    expect(unknown._tag === "Rejected" ? unknown.reason : null).toContain("not waiting")
  })
})

// ---- the store ---------------------------------------------------------------------------

const tempDb = () => {
  const dir = mkdtempSync(join(tmpdir(), "r1-r3-"))
  dirs.push(dir)
  return join(dir, "c3code.db")
}

const withStore = <A>(file: string, program: Effect.Effect<A, unknown, TeamStore.TeamStore>) =>
  Effect.runPromise(program.pipe(Effect.provide(TeamStore.layerSqlite(file, context)))) as Promise<A>

const reason = (result: { readonly _tag: string; readonly failure?: unknown }) =>
  result._tag === "Failure" ? String(get(result.failure, "reason")) : "accepted"

describe("R1 in the store: a late write is refused and recorded, in one transaction", () => {
  it("refuses an event after its turn ended, and events from an earlier process; the state is unchanged", async () => {
    const file = tempDb()
    const outcome = await withStore(
      file,
      Effect.gen(function* () {
        const store = yield* TeamStore.TeamStore
        const run = (actor: Actor, command: Command) => store.execute("team", actor, null, command)
        const start = Effect.fnUntraced(function* (launchId: string) {
          const launch = { agentId: "lead", launchId }
          yield* run(system, { _tag: "BeginLaunch", ...launch, tokenHash: `hash-${launchId}` })
          yield* run(system, { _tag: "RecordProcess", ...launch, pid: 10, startTime: "t" })
          const tools = toolsForRole("lead")
          yield* run(system, { _tag: "RecordReady", ...launch, sessionId: "s", tools, mcpVersion: "2025-06-18" })
          yield* run(system, { _tag: "BeginTurn", ...launch, turnId: `turn-${launchId}` })
        })
        yield* run(user, { _tag: "CreateTeam", goal: "g", lead: "sim-a" })
        yield* start("one")
        const turn = { agentId: "lead", launchId: "one", turnId: "turn-one" } as const
        yield* run(system, { _tag: "TurnStarted", ...turn, providerTurnId: "p1" })
        const end: Command = { _tag: "TurnEnded", ...turn, providerTurnId: "p1", outcome: "completed" }
        yield* run(system, end)
        const afterTurn = (yield* store.snapshot("team")).seq
        // The same end again, as if it arrived late.
        const lateEnd = yield* Effect.result(run(system, end))
        const afterLateEnd = (yield* store.snapshot("team")).seq

        // A new process for the lead; then messages from the old one.
        yield* run(user, { _tag: "StopTeam" })
        yield* run(system, { _tag: "RecordEnd", agentId: "lead", launchId: "one", confirmed: true, detail: "" })
        yield* run(user, { _tag: "ResumeTeam" })
        yield* start("two")
        const before = yield* store.snapshot("team")
        const fromOld = yield* Effect.result(
          run(system, { _tag: "RecordUnapproved", agentId: "lead", launchId: "one", tool: "Bash", detail: null }),
        )
        const oldAgent: Actor = { _tag: "Agent", agentId: "lead", launchId: "one" }
        const oldCall = yield* Effect.result(run(oldAgent, { _tag: "ProposePlan", plan: plan([task("a")]) }))
        const after = yield* store.snapshot("team")
        return {
          afterTurn,
          afterLateEnd,
          lateEnd,
          before,
          fromOld,
          oldCall,
          after,
          late: yield* store.lateWrites("team"),
        }
      }),
    )
    expect(reason(outcome.lateEnd)).toBe("this is not the current turn")
    expect(outcome.afterLateEnd).toBe(outcome.afterTurn)
    expect(reason(outcome.fromOld)).toBe("this is an earlier launch")
    expect(reason(outcome.oldCall)).toBe("this agent session is no longer active")
    expect(outcome.after).toEqual(outcome.before)
    expect(outcome.after.team.agents.lead?.launchId).toBe("two")
    expect(outcome.after.team.unapproved).toEqual([])
    expect(outcome.late.map((w) => [w.actor, w.command, w.agentId, w.launchId, w.reason])).toEqual([
      ["system", "TurnEnded", "lead", "one", "this is not the current turn"],
      ["system", "RecordUnapproved", "lead", "one", "this is an earlier launch"],
      ["agent", "ProposePlan", "lead", "one", "this agent session is no longer active"],
    ])
  })
})

describe("R2: migrating keeps the history, after a copy", () => {
  it("copies a version 2 database, then adds the new columns and tables; the team still loads", async () => {
    const file = tempDb()
    await withStore(
      file,
      Effect.gen(function* () {
        const store = yield* TeamStore.TeamStore
        yield* store.execute("team", user, "create", { _tag: "CreateTeam", goal: "g", lead: "sim-a" })
      }),
    )
    // Back to the layout before R1–R3, as an earlier C3Code left it.
    const db = new DatabaseSync(file)
    db.exec(`DROP TABLE late_writes;
      ALTER TABLE outbox DROP COLUMN attempt_count;
      ALTER TABLE outbox DROP COLUMN last_error;
      ALTER TABLE outbox DROP COLUMN available_at;
      UPDATE projections SET team = json_remove(team, '$.effects', '$.agents.lead.hooks',
        '$.agents.lead.activity', '$.agents.lead.draft', '$.agents.lead.programStatus', '$.messages[0].read');
      UPDATE events SET payload = json_remove(payload, '$.unread');
      PRAGMA user_version = 2;`)
    const events = (db.prepare("SELECT count(*) AS n FROM events").get() as { n: number }).n
    db.close()
    expect(events).toBeGreaterThan(0)

    const loaded = await withStore(
      file,
      Effect.gen(function* () {
        const store = yield* TeamStore.TeamStore
        return {
          unreadable: [...store.unreadable.keys()],
          team: yield* store.load("team"),
          events: (yield* store.events("team")).length,
          outbox: yield* store.outbox("team"),
        }
      }),
    )
    expect(loaded.unreadable).toEqual([])
    expect(loaded.events).toBe(events)
    expect(loaded.team.effects).toEqual([])
    // O4 (version 4): an agent from before it reported nothing.
    expect(loaded.team.agents.lead).toMatchObject({ hooks: null, activity: null, draft: false, programStatus: null })
    // O5-2 (version 5): a message from before was typed in full, so it counts as read.
    expect(loaded.team.messages.map((m) => [m.kind, m.read])).toEqual([["goal", true]])
    expect(loaded.outbox.map((e) => [e.intent._tag, e.status, e.attempts, e.lastError, e.availableAt])).toEqual([
      ["StartLaunch", "pending", 0, null, null],
    ])

    // The copy is the database as it was, readable by this user only.
    const copy = `${file}.v2.backup`
    expect(statSync(copy).mode & 0o777).toBe(0o600)
    const old = new DatabaseSync(copy, { readOnly: true })
    expect(old.prepare("PRAGMA user_version").get()).toEqual({ user_version: 2 })
    expect((old.prepare("SELECT count(*) AS n FROM events").get() as { n: number }).n).toBe(events)
    old.close()
    // A database that is up to date is not copied.
    await withStore(file, Effect.void)
    expect(existsSync(`${file}.v${LATEST_VERSION}.backup`)).toBe(false)
  })
})

// ---- the server ---------------------------------------------------------------------------

interface OutboxRow {
  readonly tag: string
  readonly status: string
  readonly attempts: number
  readonly error: string | null
}

const outbox = (w: World): ReadonlyArray<OutboxRow> => {
  const db = new DatabaseSync(w.dbPath, { readOnly: true })
  try {
    return (
      db.prepare("SELECT payload, status, attempt_count, last_error FROM outbox ORDER BY id").all() as Array<{
        payload: string
        status: string
        attempt_count: number
        last_error: string | null
      }>
    ).map((row) => ({
      tag: (JSON.parse(row.payload) as Intent)._tag,
      status: row.status,
      attempts: row.attempt_count,
      error: row.last_error,
    }))
  } finally {
    db.close()
  }
}

const rows = (w: World, tag: Intent["_tag"]) => outbox(w).filter((r) => r.tag === tag)

/** Makes the database refuse to mark this kind of step started, as a full disk would. */
const refuseStart = (w: World, tag: Intent["_tag"]) => {
  const db = new DatabaseSync(w.dbPath, { timeout: 5000 })
  db.exec(`CREATE TRIGGER refuse_start BEFORE UPDATE OF status ON outbox
    WHEN NEW.status = 'started' AND json_extract(NEW.payload, '$._tag') = '${tag}'
    BEGIN SELECT RAISE(ABORT, 'refused by the test'); END`)
  db.close()
}
const allowStart = (w: World) => {
  const db = new DatabaseSync(w.dbPath, { timeout: 5000 })
  db.exec("DROP TRIGGER refuse_start")
  db.close()
}

describe("R2: attempts, errors and the limit", () => {
  it("a Git step that fails is tried again, and its attempts and last error are saved", async () => {
    const repo = makeRepo(dirs)
    const w = (world = new World({ plan: plan([gitTask("api")]) }))
    await w.start({ access: "worker-tools", repo, failAt: "intent:InspectRepo:2", retryDelayMs: 100 })
    expect((await w.begin()).status).toBe(200)
    expect(rows(w, "InspectRepo").map((r) => [r.status, r.attempts])).toEqual([["done", 3]])
    expect(rows(w, "InspectRepo")[0]!.error).toContain("test failure 2 of InspectRepo")
    expect(w.output).toContain("InspectRepo for team team failed (attempt 1)")
    expect((await w.team()).effects).toEqual([])
  })

  it("at the limit it waits for the user as failed; nothing more happens until the user redoes it", async () => {
    const repo = makeRepo(dirs)
    const w = (world = new World({ plan: plan([gitTask("api")]) }))
    await w.start({ access: "worker-tools", repo, failAt: "intent:InspectRepo:3", retryDelayMs: 50 })
    await w.user({ _tag: "CreateTeam", goal: "build the thing", lead: "sim-a" })
    const team = await w.untilTeam("the held step", (t) => t.effects.length > 0)
    expect(team.effects.map((e) => [e.intent._tag, e.state, e.attempts])).toEqual([["InspectRepo", "failed", 3]])
    expect(team.effects[0]!.detail).toContain("test failure 3 of InspectRepo")
    await pause(500)
    expect(rows(w, "InspectRepo").map((r) => [r.status, r.attempts])).toEqual([["failed", 3]])
    expect((await w.team()).git?.inspection ?? null).toBeNull()

    const effectId = team.effects[0]!.id
    expect((await w.user({ _tag: "SettleEffect", effectId, choice: "redo" })).status).toBe(200)
    const inspected = await w.untilTeam("the inspection", (t) => t.git?.inspection != null)
    expect(inspected.effects).toEqual([])
    expect(rows(w, "InspectRepo").map((r) => r.status)).toEqual(["failed", "done"])
  })

  it("a step that may have partly happened is not tried again: it waits for the user as uncertain", async () => {
    const w = (world = new World({ plan: plan([task("api")]) }))
    await w.start({ failAt: "intent:SendTurn:1", retryDelayMs: 50 })
    await w.user({ _tag: "CreateTeam", goal: "build the thing", lead: "sim-a" })
    const team = await w.untilTeam("the held step", (t) => t.effects.length > 0)
    expect(team.effects.map((e) => [e.intent._tag, e.state, e.attempts])).toEqual([["SendTurn", "uncertain", 1]])
    await pause(500)
    expect(rows(w, "SendTurn").map((r) => r.status)).toEqual(["uncertain"])
    expect(w.log().filter((e) => e.role === "lead" && e.event === "turn")).toEqual([])

    // Redo: checked against the state again, then sent once.
    const effectId = team.effects[0]!.id
    expect((await w.user({ _tag: "SettleEffect", effectId, choice: "redo" })).status).toBe(200)
    await w.untilTeam("the plan", (t) => t.pending !== null)
    expect(w.log().filter((e) => e.role === "lead" && e.event === "turn").length).toBe(1)
    expect(rows(w, "SendTurn").map((r) => r.status)).toEqual(["uncertain", "done"])
  })
})

describe("R2: saved before it happens", () => {
  it("if starting the agent cannot be saved, the agent does not start, and the error is logged", async () => {
    const w = (world = new World({ plan: plan([task("api")]) }))
    await w.start()
    refuseStart(w, "StartLaunch")
    await w.user({ _tag: "CreateTeam", goal: "build the thing", lead: "sim-a" })
    await w.until("the error", () => w.output.includes("could not handle changed for team team"))
    await pause(300)
    const { team, events } = await w.read()
    expect(team.agents.lead?.process).toBe("requested")
    expect(events.filter((e) => e._tag === "LaunchStarting")).toEqual([])
    expect(w.log()).toEqual([])
    expect(rows(w, "StartLaunch").map((r) => [r.status, r.attempts])).toEqual([["pending", 0]])
    expect(w.output).toContain("refused by the test")

    // Once the database takes writes again, the next change starts it.
    allowStart(w)
    await w.user({ _tag: "SendToLead", text: "hello" })
    await w.untilTeam("the lead", (t) => t.agents.lead?.process === "running")
  })

  it("if merging cannot be saved, nothing is merged, and the error is logged", async () => {
    const repo = makeRepo(dirs)
    const w = (world = new World({
      plan: plan([gitTask("api")]),
      behavior: { api: writes({ "src/api/a.txt": "by api\n" }) },
      lifetimeMs: 120_000,
    }))
    await w.start({ access: "worker-tools", repo })
    refuseStart(w, "MergeTasks")
    const approver = autoApprove(w)
    stops.push(approver.stop)
    expect((await w.begin()).status).toBe(200)
    await untilTeam(w, "the recorded task", (t) => t.git?.tasks.api?.record != null)
    await w.until("the error", () => w.output.includes("refused by the test"), 30_000)
    await pause(500)
    const { team, events } = await w.read()
    expect(team.git!.merge.commit).toBeNull()
    expect(events.filter((e) => e._tag === "MergeRecorded")).toEqual([])
    expect(() => gitIn(repo, "rev-parse", "--verify", "--quiet", "refs/c3code/team/merge")).toThrow()
    expect(rows(w, "MergeTasks").every((r) => r.status === "pending" && r.attempts === 0)).toBe(true)
  })
})

describe("R3: steps bound to a launch are retired at a restart", () => {
  it("a waiting turn for a launch the restart ended is never sent", async () => {
    const w = (world = new World({ plan: plan([task("api")]) }))
    await w.start()
    await w.user({ _tag: "CreateTeam", goal: "build the thing", lead: "sim-a" })
    const team = await w.untilTeam("the plan", (t) => t.pending !== null && t.agents.lead?.turn === null)
    expect(await w.killServer()).toBe("SIGKILL")
    const turns = w.log().filter((e) => e.role === "lead" && e.event === "turn").length
    // As if the server had saved a turn for the lead and stopped before sending it.
    const launchId = team.agents.lead!.launchId!
    const db = new DatabaseSync(w.dbPath)
    const seq = (db.prepare("SELECT max(seq) AS seq FROM events").get() as { seq: number }).seq
    db.prepare("INSERT INTO outbox (team_id, seq, payload, status) VALUES ('team', ?, ?, 'pending')").run(
      seq,
      JSON.stringify({ _tag: "SendTurn", agentId: "lead", launchId }),
    )
    db.close()

    await w.start()
    await w.untilTeam("the restart", (t) => t.status === "interrupted")
    await pause(500)
    expect(rows(w, "SendTurn").at(-1)!.status).toBe("retired")
    expect(w.log().filter((e) => e.role === "lead" && e.event === "turn").length).toBe(turns)
    expect((await w.team()).effects).toEqual([])
  })
})
