/** E1–E8 with a real server and real agent processes. The agents are still simulated. */
import { execFile } from "node:child_process"
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import type { Team } from "@c3code/core"
import { listProcesses } from "../src/infra/processes.ts"
import type { LogEntry } from "../sim/script.ts"
import { isAlive, pause, plan, task, World } from "./harness.ts"

let world: World
afterEach(() => world.cleanup())

const providers = ["sim-a", "sim-b"] as const
const turnsOf = (role: string) => world.log().filter((e) => e.role === role && e.event === "turn")
const kinds = (entry: LogEntry) => (entry.data as ReadonlyArray<{ kind: string }>).map((m) => m.kind)
const infos = () => world.log().filter((e) => e.event === "info" && e.data.version !== undefined)
const faults = (team: Team) => team.faults.map((f) => `${f.agentId}:${f.reason}`)

const untilStopped = () => world.untilTeam("stopped", (t) => t.status === "stopped")

describe.each(providers)("E1: turn results (%s)", (provider) => {
  it.each(["failed", "interrupted"] as const)(
    "after a turn is %s, nothing more is sent to that agent until the user continues it",
    async (outcome) => {
      world = new World({
        plan: plan([task("api", provider), task("ui", provider)]),
        behavior: { api: { firstTurn: outcome } },
      })
      await world.start()
      await world.begin()
      const team = await world.untilTeam(
        "the pause and the other result",
        (t) => t.agents["w-api"]?.paused === outcome && t.results.ui !== undefined,
      )
      expect([team.status, team.results.api, team.agents["w-api"]?.process]).toEqual(["active", undefined, "running"])
      await pause(400)
      expect(turnsOf("worker").filter((e) => JSON.stringify(e.data).includes('"api"'))).toHaveLength(1)
      expect((await world.user({ _tag: "ContinueAgent", agentId: "w-ui" })).status).toBe(409)

      expect((await world.user({ _tag: "ContinueAgent", agentId: "w-api" })).status).toBe(200)
      const done = await world.untilTeam("the result", (t) => t.results.api !== undefined)
      expect(done.agents["w-api"]?.paused).toBeNull()
      // Only the new instructions are sent, not the task again.
      const api = turnsOf("worker").filter((e) => JSON.stringify(e.data).includes('"api"'))
      expect(api.map(kinds)).toEqual([["task"], ["continue"]])
      expect((await world.read()).events.filter((e) => e._tag === "LaunchStarting")).toHaveLength(3)
    },
  )
})

describe("E1: messages for an agent waiting for the user", () => {
  it("stay queued until the user continues it, then arrive once and in order", async () => {
    world = new World({ plan: plan([task("api")]), behavior: { lead: { firstTurn: "failed", delayMs: 300 } } })
    await world.start()
    await world.user({ _tag: "CreateTeam", goal: "build", lead: "sim-a" })
    await world.untilTeam("the lead's turn", (t) => t.agents.lead?.turn?.phase === "active")
    for (const text of ["one", "two"]) await world.user({ _tag: "SendToLead", text })
    await world.untilTeam("the pause", (t) => t.agents.lead?.paused === "failed")
    await pause(400)
    expect((await world.team()).messages.map((m) => m.delivery)).toEqual(["delivered", "queued", "queued"])
    expect(turnsOf("lead")).toHaveLength(1)

    await world.user({ _tag: "ContinueAgent", agentId: "lead" })
    await world.untilTeam("the plan", (t) => t.pending !== null)
    expect(turnsOf("lead").map(kinds)).toEqual([["goal"], ["user", "user", "continue"]])
  })

  it("are marked unsent if the provider refused the turn, because they never arrived", async () => {
    world = new World({ plan: plan([task("api", "sim-b")]), behavior: { lead: { firstTurn: "refused" } } })
    await world.start()
    await world.user({ _tag: "CreateTeam", goal: "build", lead: "sim-b" })
    const team = await world.untilTeam("the pause", (t) => t.agents.lead?.paused === "failed")
    expect(team.messages.map((m) => m.delivery)).toEqual(["unsent"])
  })
})

describe.each(providers)("E2: a turn C3Code did not start (%s)", (provider) => {
  it("stops the team, and its actions never change anything", async () => {
    world = new World({ plan: plan([task("api")]), behavior: { lead: { ownTurn: true } } })
    await world.start()
    await world.user({ _tag: "CreateTeam", goal: "build", lead: provider })
    await world.untilTeam("the first turn's end", (t) => t.pending !== null && t.agents.lead?.turn === null)
    writeFileSync(`${world.logPath}.own-turn`, "")
    const team = await untilStopped()
    expect(faults(team)).toEqual(["lead:unexpected-turn"])
    // The plan is still the one from the turn C3Code started.
    expect([team.planVersion, team.pending?.plan]).toEqual([1, plan([task("api")])])
    const [inTurn, between, ...later] = world
      .log()
      .filter((e) => e.event === "result" && e.data.name === "propose_plan")
      .map((e) => e.data)
    expect(inTurn.ok).toEqual({ version: 1 })
    // This was refused before the unexpected turn was even reported.
    expect(between.error).toContain("has not started a turn")
    expect(later.every((data) => data.ok === undefined)).toBe(true)
  })
})

const interrupt = async (resumed: object) => {
  world = new World({ plan: plan([task("api")]), behavior: { lead: { hang: true } } })
  await world.start()
  await world.user({ _tag: "CreateTeam", goal: "build", lead: "sim-a" })
  const before = await world.untilTeam("the lead's turn", (t) => t.agents.lead?.turn?.phase === "active")
  expect(before.agents.lead?.sessionId).toBe(infos()[0]?.data.sessionId)
  await world.user({ _tag: "StopTeam" })
  await untilStopped()
  world.writeScript({ plan: plan([task("api")]), behavior: { resumed } })
  await world.user({ _tag: "ResumeTeam" })
  return before.agents.lead!.sessionId
}

describe("E3: turn and session ids", () => {
  it.each(providers)("%s: saves both turn ids and ignores old or repeated messages", async (provider) => {
    world = new World({
      plan: plan([task("api", provider)], provider),
      behavior: { lead: { noisy: true }, api: { noisy: true, ask: "which?" }, reviewer: { noisy: true } },
      answers: { api: "this one" },
    })
    await world.start()
    await world.begin(provider)
    await world.untilTeam("the review to reach the lead", (t) => t.review !== null && t.agents.lead?.turn === null)
    const { team, events } = await world.read()
    expect(faults(team)).toEqual([])
    expect(Object.values(team.agents).map((a) => a.paused)).toEqual([null, null, null])
    const started = events.filter((e) => e._tag === "TurnStarted")
    const ended = events.filter((e) => e._tag === "TurnEnded")
    expect(started.length).toBeGreaterThanOrEqual(6)
    expect(new Set(started.map((e) => e.turnId)).size).toBe(started.length)
    expect(new Set(started.map((e) => e.providerTurnId)).size).toBe(started.length)
    for (const e of started) expect(e.providerTurnId === e.turnId).toBe(provider === "sim-a")
    expect(ended.every((e) => e.outcome === "completed")).toBe(true)
    expect(new Set(ended.map((e) => e.turnId)).size).toBe(ended.length)
  })

  it("works when a turn's end arrives before its reply", async () => {
    const endFirst = { endFirst: true }
    world = new World({
      plan: plan([task("api", "sim-b")], "sim-b"),
      behavior: { lead: endFirst, api: endFirst, reviewer: endFirst },
    })
    await world.start()
    await world.begin("sim-b")
    expect(faults(await world.untilTeam("the review", (t) => t.review !== null))).toEqual([])
  })

  it("resumes the same session in a new launch", async () => {
    const sessionId = await interrupt({})
    const team = await world.untilTeam("the plan", (t) => t.pending !== null)
    expect(team.agents.lead?.sessionId).toBe(sessionId)
    expect(infos().map((e) => e.data.resume)).toEqual([null, sessionId])
  })

  it("stops the team if a different session was resumed, before sending anything", async () => {
    await interrupt({ ready: "wrong-session" })
    const team = await world.untilTeam("the fault", (t) => t.faults.length > 0 && t.status === "stopped")
    expect(faults(team)).toEqual(["lead:wrong-session"])
    expect(turnsOf("lead")).toHaveLength(1)
  })
})

describe("E4: checks before the first message", () => {
  it.each([
    ["extra-tool", "wrong-tools"],
    ["missing-tool", "wrong-tools"],
    ["failed", "mcp-not-connected"],
    ["claimed", "mcp-not-connected"],
    ["never", "not-ready-in-time"],
  ] as const)("%s stops the team before anything is sent", async (ready, reason) => {
    for (const lead of providers) {
      world = new World({ plan: plan([task("api")]), behavior: { lead: { ready } } })
      await world.start({ readyTimeoutMs: 1_500 })
      await world.user({ _tag: "CreateTeam", goal: "build", lead })
      const team = await untilStopped()
      expect([lead, faults(team)]).toEqual([lead, [`lead:${reason}`]])
      expect(team.messages.map((m) => m.delivery)).toEqual(["unsent"])
      expect(turnsOf("lead")).toEqual([])
      if (lead !== providers.at(-1)) await world.cleanup()
    }
  })

  it("also checks workers, and stops the whole team", async () => {
    world = new World({ plan: plan([task("api")]), behavior: { worker: { ready: "extra-tool" } } })
    await world.start()
    await world.begin()
    const team = await untilStopped()
    expect(faults(team)).toEqual(["w-api:wrong-tools"])
    expect(turnsOf("worker")).toEqual([])
    for (const pid of new Set(world.log().map((e) => e.pid))) expect(await isAlive(pid)).toBe(false)
  })

  it("an agent that is ready in time is not stopped later", async () => {
    world = new World({ plan: plan([task("api")]) })
    await world.start({ readyTimeoutMs: 700 })
    await world.begin()
    await world.untilTeam("the result", (t) => t.results.api !== undefined)
    await pause(1_000)
    const team = await world.team()
    expect([team.status, faults(team)]).toEqual(["active", []])
  })
})

describe("E5: both MCP versions", () => {
  it.each([
    ["2025-06-18", "2026-07-28"],
    ["2026-07-28", "2025-06-18"],
  ] as const)("sim-a on %s and sim-b on %s complete the workflow", async (a, b) => {
    world = new World({ plan: plan([task("api", "sim-b")], "sim-a"), mcp: { "sim-a": a, "sim-b": b } })
    await world.start()
    await world.begin("sim-a")
    const team = await world.untilTeam("the review", (t) => t.review !== null)
    const versions = Object.fromEntries(Object.values(team.agents).map((x) => [x.id, x.mcpVersion]))
    expect(versions).toEqual({ lead: a, "w-api": b, reviewer: a })
  })
})

describe.each(providers)("E6: unknown messages and approvals (%s)", (provider) => {
  it.each([
    ["text that is not JSON", "my key is TOKEN"],
    ["an unknown message", '{"event":"TOKEN","method":"TOKEN"}'],
  ])("stops the team after %s, without saving any of it", async (_name, rawLine) => {
    world = new World({ plan: plan([task("api")]), behavior: { lead: { rawLine, delayMs: 5_000 } } })
    await world.start()
    await world.user({ _tag: "CreateTeam", goal: "build", lead: provider })
    const team = await untilStopped()
    expect([faults(team), team.pending]).toEqual([["lead:unknown-message"], null])
    const [token] = world.tokens()
    expect(token).toMatch(/^[\w-]{43}$/)
    expect(JSON.stringify(await world.read()) + world.output).not.toContain(token)
    expect(JSON.stringify(await world.read())).not.toContain("my key is")
  })

  it("denies every approval, saves the denial, and the agent can continue", async () => {
    world = new World({ plan: plan([task("api", provider)]), behavior: { api: { askApproval: true } } })
    await world.start()
    await world.begin()
    await world.untilTeam("the result", (t) => t.results.api !== undefined)
    const replies = world.log().filter((e) => e.event === "approval")
    expect(replies.map((e) => e.data)).toEqual([provider === "sim-a" ? "deny" : "decline"])
    const { events } = await world.read()
    expect(events.filter((e) => e._tag === "ApprovalDenied").map((e) => e.agentId)).toEqual(["w-api"])
    // Only the fact that it was denied is saved, not what the agent asked for.
    expect(JSON.stringify(events)).not.toContain("rm -rf")
  })
})

const withLauncher = async () => {
  world = new World({
    plan: plan([task("api")]),
    behavior: { lead: { hang: true, ignoreSigterm: true, ignoreEof: true } },
  })
  await world.start({ launcher: true })
  await world.user({ _tag: "CreateTeam", goal: "build", lead: "sim-b" })
  const team = await world.untilTeam("the lead's turn", (t) => t.agents.lead?.turn?.phase === "active")
  const launcher = team.agents.lead!.pid!
  const real = world.log()[0]!.pid
  expect(real).not.toBe(launcher)
  return { launcher, real }
}

describe("E7: stopping closes the program", () => {
  it("queued messages are never sent, and actions during the stop change nothing", async () => {
    world = new World({
      plan: plan([task("api")]),
      behavior: { lead: { delayMs: 700, ignoreSigterm: true, ignoreEof: true } },
    })
    await world.start()
    await world.user({ _tag: "CreateTeam", goal: "build", lead: "sim-a" })
    await world.untilTeam("the lead's turn", (t) => t.agents.lead?.turn?.phase === "active")
    for (const text of ["one", "two"]) await world.user({ _tag: "SendToLead", text })
    await pause(350)
    await world.user({ _tag: "StopTeam" })
    const team = await untilStopped()
    expect(team.messages.map((m) => m.delivery)).toEqual(["delivered", "unsent", "unsent"])
    expect([team.pending, turnsOf("lead").length]).toEqual([null, 1])
    for (const pid of new Set(world.log().map((e) => e.pid))) expect(await isAlive(pid)).toBe(false)
  })

  it("closes input first, so an agent that only exits when input closes still stops", async () => {
    world = new World({ plan: plan([task("api")]), behavior: { lead: { hang: true, ignoreSigterm: true } } })
    await world.start()
    await world.user({ _tag: "CreateTeam", goal: "build", lead: "sim-a" })
    await world.untilTeam("the lead's turn", (t) => t.agents.lead?.turn?.phase === "active")
    const began = Date.now()
    await world.user({ _tag: "StopTeam" })
    const { pid } = world.log()[0]!
    await world.until("the agent to exit", async () => !(await isAlive(pid)))
    // Without this, it would run until the forced stop, at least 500 ms later.
    expect(Date.now() - began).toBeLessThan(450)
    await untilStopped()
  })

  it("stops an agent started through a launcher", async () => {
    const { launcher, real } = await withLauncher()
    await world.user({ _tag: "StopTeam" })
    await untilStopped()
    expect([await isAlive(launcher), await isAlive(real)]).toEqual([false, false])
  })

  it("still finds and stops the agent after its launcher has exited", async () => {
    const { launcher, real } = await withLauncher()
    process.kill(launcher, "SIGKILL")
    await world.untilTeam("unknown", (t) => t.agents.lead?.process === "unknown")
    expect(await isAlive(real)).toBe(true)
    expect((await world.user({ _tag: "ResumeTeam" })).body.rejected).toContain("not confirmed")
    await world.user({ _tag: "StopTeam" })
    await untilStopped()
    expect(await isAlive(real)).toBe(false)
  })

  it("gives each agent its own empty folder that only this user can open", async () => {
    world = new World({ plan: plan([task("api"), task("ui")]) })
    await world.start()
    await world.begin()
    await world.untilTeam("both results", (t) => Object.keys(t.results).length === 2)
    const folders = infos().map((e) => e.data.cwd as string)
    expect(folders.map((f) => f.split("/").slice(-3).join("/")).toSorted()).toEqual([
      "agents/team/lead",
      "agents/team/w-api",
      "agents/team/w-ui",
    ])
    expect(infos().map((e) => e.data.files)).toEqual([[], [], []])
    for (const folder of folders) expect(statSync(folder).mode & 0o777).toBe(0o700)
  })
})

/** Every process's command line, and every environment macOS lets this user read. */
const processText = () =>
  new Promise<string>((done, fail) => {
    execFile("/bin/ps", ["-axEww", "-o", "pid=,command="], { maxBuffer: 128_000_000 }, (error, stdout) =>
      error === null ? done(stdout) : fail(error),
    )
  })

describe("E8: credentials", () => {
  it("are not in command lines, environments, output, the database, logs, work folders or the user interface", async () => {
    world = new World({
      plan: plan([task("api", "sim-b"), task("ui", "sim-a")], "sim-a"),
      behavior: {
        lead: { leakToken: true },
        api: { leakToken: true, ask: "which one?" },
        ui: { leakToken: true, delayMs: 1_200 },
        reviewer: { leakToken: true },
      },
      answers: { api: "this one" },
    })
    await world.start()
    await world.begin()
    await world.until("three agents", () => world.tokens().length === 3)
    const during = await processText()
    // The search can see these processes, including the marker in their environments.
    const marked = (await listProcesses())!.filter((p) => world.log().some((e) => e.launchId === p.marker))
    expect(marked.length).toBeGreaterThanOrEqual(3)
    for (const p of marked) expect(during).toContain(`C3_LAUNCH_ID=${p.marker}`)

    await world.untilTeam("the review", (t) => t.review !== null)
    const after = await processText()
    const seen = JSON.stringify(await world.read())
    const agentTokens = world.tokens()
    expect(new Set(agentTokens).size).toBe(4)

    const files = readdirSync(world.dir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name))
    expect(files.map((f) => f.slice(world.dir.length + 1))).toEqual(
      expect.arrayContaining(["data/c3code.db", "data/c3code.db-wal", "agents.jsonl", "data/launch-credential"]),
    )
    // M7: once used, the launch credential is replaced in its file by a new one.
    const renewed = readFileSync(world.tokenPath, "utf8")
    expect(renewed).not.toBe(world.launchCredential)
    for (const token of [...agentTokens, world.userToken, world.launchCredential, renewed]) {
      const places = { during, after, seen, output: world.output }
      expect(Object.entries(places).flatMap(([name, text]) => (text.includes(token) ? [name] : []))).toEqual([])
      const found = files.filter((file) => readFileSync(file).includes(token))
      expect(found).toEqual(token === renewed ? [world.tokenPath] : [])
    }

    // Each role tried to send its own token, and every attempt was refused.
    const attempts = world.log().filter((e) => e.event === "info" && e.data.leak !== undefined && e.data.sent)
    expect(new Set(attempts.map((e) => e.data.leak))).toEqual(
      new Set(["propose_plan", "assign_task", "ask_lead", "answer_question", "submit_result", "submit_review"]),
    )
    for (const e of attempts) expect([e.data.leak, e.data.error]).toEqual([e.data.leak, expect.any(String)])
  })
})
