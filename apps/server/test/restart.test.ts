import { afterEach, describe, expect, it } from "vitest"
import { isAlive, pause, plan, task, World } from "./harness.ts"

let world: World
afterEach(() => world.cleanup())

const launches = async (agentId: string) =>
  (await world.read()).events.filter((e) => e._tag === "LaunchStarting" && e.agentId === agentId).length
const workerTurns = () => world.log().filter((e) => e.role === "worker" && e.event === "turn")

/** After a restart, nothing may start or be sent by itself. */
const expectNothingAutomatic = async () => {
  const before = (await world.read()).events.length
  const turns = world.log().filter((e) => e.event === "turn").length
  await pause(700)
  expect((await world.read()).events.length).toBe(before)
  expect(world.log().filter((e) => e.event === "turn").length).toBe(turns)
}

const settle = async () => {
  for (const agent of Object.values((await world.team()).agents)) {
    if (agent.process !== "unknown") continue
    await world.until(`${agent.id} to exit`, async () => {
      const { body } = await world.user({ _tag: "RecheckAgent", agentId: agent.id })
      return body.result?.check === "exited" || body.rejected !== undefined
    })
  }
}

describe("D4: the server crashes around starting a worker", () => {
  it("requested: nothing was started, and it stays that way until the user continues", async () => {
    world = new World({ plan: plan([task("api")]) })
    await world.start({ crashAt: "requested:worker" })
    await world.begin().catch(() => null)
    expect(await world.serverExit()).toBe("SIGKILL")

    await world.start()
    const team = await world.team()
    expect([team.status, team.agents["w-api"]?.process]).toEqual(["interrupted", "interrupted"])
    expect(team.messages.find((m) => m.kind === "task")?.delivery).toBe("unsent")
    await expectNothingAutomatic()
    expect([await launches("w-api"), workerTurns()]).toEqual([0, []])

    await settle()
    await world.user({ _tag: "ResumeTeam" })
    await world.untilTeam("the result", (t) => t.results.api !== undefined)
    expect(await launches("w-api")).toBe(1)
  })

  it.each([
    ["before-spawn", "nothing was started"],
    ["after-spawn", "the worker started, but its PID was not saved"],
  ])("%s: %s", async (point) => {
    world = new World({ plan: plan([task("api")]) })
    await world.start({ crashAt: `${point}:worker` })
    // The server may crash before it answers this request.
    await world.begin().catch(() => null)
    expect(await world.serverExit()).toBe("SIGKILL")

    await world.start()
    const team = await world.team()
    expect(team.status).toBe("interrupted")
    // The PID was never saved, so this stays unknown until the user asks for a check.
    expect([team.agents["w-api"]?.process, team.agents["w-api"]?.pid]).toEqual(["unknown", null])
    expect((await world.user({ _tag: "ResumeTeam" })).body.rejected).toContain("not confirmed")
    await expectNothingAutomatic()
    expect(await launches("w-api")).toBe(1)

    await settle()
    expect((await world.user({ _tag: "ResumeTeam" })).status).toBe(200)
    const done = await world.untilTeam("the result", (t) => t.results.api !== undefined)
    expect(Object.keys(done.agents)).toEqual(["lead", "w-api"])
    expect(await launches("w-api")).toBe(2)
    expect(new Set(workerTurns().map((e) => e.launchId)).size).toBe(1)
  })

  it("after-spawn: finds a worker that is still running, even without a saved PID", async () => {
    // "" applies before the agent knows its role, because it never got its first message.
    world = new World({ plan: plan([task("api")]), behavior: { "": { ignoreEof: true, ignoreSigterm: true } } })
    await world.start({ crashAt: "after-spawn:worker" })
    await world.begin().catch(() => null)
    expect(await world.serverExit()).toBe("SIGKILL")

    await world.start()
    const recheck = () => world.user({ _tag: "RecheckAgent", agentId: "w-api" })
    expect((await recheck()).body.result).toEqual({ check: "alive" })
    expect((await world.user({ _tag: "ResumeTeam" })).body.rejected).toContain("not confirmed")
    await world.user({ _tag: "StopTeam" })
    await world.untilTeam("stopped", (t) => t.status === "stopped")
  })
})

describe("D4: the server crashes around sending a message", () => {
  it.each([
    ["before-send", "the message was not sent", 0],
    ["after-send", "the message was sent", 1],
  ])("%s: %s, but it is never sent again automatically", async (point, _name, turnsBefore) => {
    world = new World({ plan: plan([task("api")]), behavior: { api: { hang: true } } })
    await world.start({ crashAt: `${point}:worker` })
    await world.begin().catch(() => null)
    expect(await world.serverExit()).toBe("SIGKILL")
    await world.start()
    const message = () => world.team().then((t) => t.messages.find((m) => m.kind === "task"))
    // The server cannot tell the two cases apart, so both must be unknown.
    expect((await message())?.delivery).toBe("unknown")
    await settle()
    await expectNothingAutomatic()
    expect(workerTurns().length).toBeLessThanOrEqual(turnsBefore)

    // Continuing gives a new message. The old one stays unknown until the user resends it.
    world.writeScript({ plan: plan([task("api")]) })
    expect((await world.user({ _tag: "ResumeTeam" })).status).toBe(200)
    await world.untilTeam("the result", (t) => t.results.api !== undefined)
    expect((await message())?.delivery).toBe("unknown")
    expect(await launches("w-api")).toBe(2)
  })
})

describe("D5: agents from before the restart", () => {
  it("an old agent that is still running is unknown, loses access, and blocks continuing until it exits", async () => {
    world = new World({
      plan: plan([task("api")]),
      behavior: { api: { hang: true, keepCalling: true, ignoreSigterm: true } },
    })
    await world.start()
    await world.begin()
    const before = await world.untilTeam("the worker's turn", (t) => t.agents["w-api"]?.turn?.phase === "active")
    const old = before.agents["w-api"]!
    await world.killServer()
    await world.start()

    const after = await world.team()
    expect([after.status, after.agents["w-api"]?.process]).toEqual(["interrupted", "unknown"])
    expect(await isAlive(old.pid!)).toBe(true)
    expect((await world.user({ _tag: "ResumeTeam" })).body.rejected).toContain("not confirmed")
    // It reaches the new server with its old token and is always refused. While the new
    // server checks old agents, its routes are not connected yet, and Effect answers 503
    // without running any C3Code code. After that, every answer must be 401.
    const eventsBefore = (await world.read()).events.length
    const statuses = await world.until("refused calls", () => {
      const all = world.log().flatMap((e) => (e.event === "http" && e.data.status !== undefined ? [e.data.status] : []))
      return all.filter((status) => status === 401).length >= 3 ? all : null
    })
    expect(statuses.join(" ")).toMatch(/^(503 )*401( 401)*$/)
    expect((await world.read()).events.length).toBe(eventsBefore)
    expect((await world.team()).results).toEqual({})
    await expectNothingAutomatic()

    // Stopping the team also stops the old agent.
    world.writeScript({ plan: plan([task("api")]) })
    await world.user({ _tag: "StopTeam" })
    await world.untilTeam("stopped", (t) => t.status === "stopped")
    expect(await isAlive(old.pid!)).toBe(false)

    // Continuing uses a new launch of the same agent, and the lead knows the task was assigned.
    expect((await world.user({ _tag: "ResumeTeam" })).status).toBe(200)
    const done = await world.untilTeam("the result", (t) => t.results.api !== undefined)
    expect(done.results).toEqual({ api: "api done after continuing" })
    expect(Object.keys(done.agents)).toEqual(["lead", "w-api"])
    expect(done.agents["w-api"]?.launchId).not.toBe(old.launchId)
    expect(await launches("w-api")).toBe(2)
  })

  it("agents that exited are interrupted, and queued messages stay unsent until the user resends them", async () => {
    world = new World({ plan: plan([task("api")]), behavior: { lead: { hang: true } } })
    await world.start()
    await world.user({ _tag: "CreateTeam", goal: "build", lead: "sim-a" })
    await world.untilTeam("the lead's turn", (t) => t.agents.lead?.turn?.phase === "active")
    await world.user({ _tag: "SendToLead", text: "also do this" })
    await world.killServer()
    world.writeScript({ plan: plan([task("api")]) })
    await world.start()
    await settle()
    const team = await world.team()
    expect([team.status, team.agents.lead?.process]).toEqual(["interrupted", "interrupted"])
    expect(team.messages.map((m) => m.delivery)).toEqual(["delivered", "unsent"])
    await expectNothingAutomatic()

    await world.user({ _tag: "ResumeTeam" })
    const resumed = await world.untilTeam("the plan", (t) => t.pending !== null && t.agents.lead?.turn === null)
    expect(resumed.messages.map((m) => m.delivery)).toEqual(["delivered", "unsent", "delivered"])
    expect((await world.user({ _tag: "ResendMessage", messageId: "m2" })).status).toBe(200)
    await world.untilTeam("the resent message", (t) => t.messages[1]?.delivery === "delivered")
    const received = world.log().filter((e) => e.event === "turn" && JSON.stringify(e.data).includes("also do this"))
    expect(received).toHaveLength(1)
  })

  it("a team that was stopping keeps its stop request after a restart", async () => {
    world = new World({
      plan: plan([task("api")]),
      behavior: { api: { hang: true, ignoreEof: true, ignoreSigterm: true } },
    })
    await world.start()
    await world.begin()
    await world.untilTeam("the worker's turn", (t) => t.agents["w-api"]?.turn?.phase === "active")
    await world.user({ _tag: "StopTeam" })
    await world.killServer()
    await world.start()
    expect((await world.user({ _tag: "ResumeTeam" })).status).toBe(409)
    await world.untilTeam("stopped", (t) => t.status === "stopped")
    for (const pid of new Set(world.log().map((e) => e.pid))) expect(await isAlive(pid)).toBe(false)
  })

  it("C1: each start replaces the launch credential, in a file only this user can read, and ends old sessions", async () => {
    world = new World({ plan: plan([task("api")]) })
    await world.start()
    const first = world.userToken
    expect(world.tokenFileMode()).toBe(0o600)
    await world.killServer()
    await world.start()
    expect(world.userToken).not.toBe(first)
    const status = (token: string) =>
      fetch(world.url("/user/teams/team"), { headers: { authorization: `Bearer ${token}` } }).then((r) => r.status)
    expect([await status(first), await status(world.userToken)]).toEqual([401, 200])
    expect(world.output).not.toContain(world.userToken)
    expect(world.output).not.toContain(world.launchCredential)
  })
})
