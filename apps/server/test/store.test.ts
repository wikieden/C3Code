/**
 * Decoding rules 2, 3 and 5 (c3code-approach 3.2) in the store, with the real server and
 * simulated agents:
 *   2. an agent's raw messages are saved before they are decoded, with secrets removed and
 *      where they were recorded;
 *   3. raw messages keep fields C3Code does not know;
 *   5. a team whose events cannot be read, or whose projection differs from its events, is
 *      not loaded; a database from a newer version is refused.
 */
import { DatabaseSync } from "node:sqlite"
import { afterEach, describe, expect, it } from "vitest"
import { REDACTED } from "../src/app/store/raw.ts"
import { plan, task, World } from "./harness.ts"

let world: World
afterEach(() => world.cleanup())

interface RawRow {
  readonly agent_id: string
  readonly launch_id: string
  readonly direction: string
  readonly text: string
  readonly redactions: string
}

const withDb = <A>(f: (db: DatabaseSync) => A, readOnly = true) => {
  const db = new DatabaseSync(world.dbPath, { readOnly })
  try {
    return f(db)
  } finally {
    db.close()
  }
}
const rawRows = () =>
  withDb(
    (db) =>
      db
        .prepare("SELECT agent_id, launch_id, direction, text, redactions FROM raw_messages ORDER BY id")
        .all() as unknown as Array<RawRow>,
  )

describe("rule 2: raw messages first", () => {
  it("saves every message both ways and every tool call, with credentials removed and marked", async () => {
    world = new World({ plan: plan([task("api")], "sim-a") })
    await world.start()
    await world.begin()
    await world.untilTeam("the review", (t) => t.review !== null)
    const rows = rawRows()
    // Every agent has all four kinds.
    for (const agentId of ["lead", "w-api", "reviewer"]) {
      const kinds = new Set(rows.filter((r) => r.agent_id === agentId).map((r) => r.direction))
      expect([agentId, [...kinds].toSorted()]).toEqual([agentId, ["from-agent", "mcp-call", "mcp-result", "to-agent"]])
    }
    // The first message to each agent carries its credential; it is removed, and where is saved.
    const tokens = world.tokens()
    expect(tokens.length).toBeGreaterThanOrEqual(3)
    for (const row of rows) for (const token of tokens) expect(row.text.includes(token)).toBe(false)
    const hellos = rows.filter((r) => r.direction === "to-agent" && r.text.includes(REDACTED))
    expect(hellos.length).toBeGreaterThanOrEqual(3)
    for (const row of hellos) {
      const at = JSON.parse(row.redactions) as Array<number>
      expect(at.length).toBeGreaterThan(0)
      for (const offset of at) expect(row.text.slice(offset, offset + REDACTED.length)).toBe(REDACTED)
    }
    // A tool call and its result, as the server saw them.
    const call = rows.find((r) => r.direction === "mcp-call" && r.text.includes('"submit_result"'))
    expect(JSON.parse(call!.text)).toMatchObject({ tool: "submit_result", params: { summary: expect.any(String) } })
  })

  it("keeps a message C3Code cannot read, with its unknown fields (rule 3), though it stops the team", async () => {
    const rawLine = '{"event":"made-up","nested":{"keep":[1,2]},"token":"TOKEN"}'
    world = new World({ plan: plan([task("api")]), behavior: { lead: { rawLine } } })
    await world.start()
    await world.user({ _tag: "CreateTeam", goal: "build the thing", lead: "sim-a" })
    const team = await world.untilTeam("the stop", (t) => t.status === "stopped")
    expect(team.faults.map((f) => f.reason)).toEqual(["unknown-message"])
    const saved = rawRows().filter((r) => r.direction === "from-agent" && r.text.includes("made-up"))
    expect(saved.map((r) => r.text)).toEqual([rawLine.replace("TOKEN", REDACTED)])
    expect(JSON.parse(saved[0]!.text).nested).toEqual({ keep: [1, 2] })
  })
})

const status = async () =>
  (await fetch(world.url("/user/teams/team"), { headers: { authorization: `Bearer ${world.userToken}` } })).status

/** A finished team, with the server stopped. */
const finished = async () => {
  world = new World({ plan: plan([task("api")]) })
  await world.start()
  await world.begin()
  await world.untilTeam("the result", (t) => t.results.api !== undefined)
  await world.user({ _tag: "StopTeam" })
  await world.untilTeam("the stop", (t) => t.status === "stopped")
  await world.killServer()
}

describe("rule 5: unreadable state stops processing", () => {
  it("does not load a team with an unknown event", async () => {
    await finished()
    withDb((db) => {
      const { seq } = db.prepare("SELECT max(seq) AS seq FROM events WHERE team_id = 'team'").get() as { seq: number }
      db.prepare("INSERT INTO events (team_id, seq, payload) VALUES ('team', ?, ?)").run(
        seq + 1,
        JSON.stringify({ _tag: "TeamRenamed", name: "x" }),
      )
      db.prepare("UPDATE projections SET seq = ? WHERE team_id = 'team'").run(seq + 1)
    }, false)
    await world.start()
    expect(await status()).not.toBe(200)
    expect((await world.user({ _tag: "ResumeTeam" })).status).not.toBe(200)
  })

  it("does not load a team whose saved projection differs from its events", async () => {
    await finished()
    withDb((db) => {
      const { team } = db.prepare("SELECT team FROM projections WHERE team_id = 'team'").get() as { team: string }
      db.prepare("UPDATE projections SET team = ? WHERE team_id = 'team'").run(
        JSON.stringify({ ...JSON.parse(team), goal: "changed outside C3Code" }),
      )
    }, false)
    await world.start()
    expect(await status()).not.toBe(200)
  })

  it("refuses a database from a newer version", async () => {
    await finished()
    withDb((db) => db.exec("PRAGMA user_version = 99"), false)
    await expect(world.start()).rejects.toThrow(/exited/)
  })
})
