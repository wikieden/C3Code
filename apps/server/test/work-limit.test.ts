/**
 * The limit on one agent's continuous work (ui-design 4.3): what is counted, and what happens
 * when it is reached, by rule and on a real server with simulated agents and terminals.
 */
import type { Command, Event, HookFact } from "@c3code/contracts"
import {
  countEvent,
  decide,
  emptyTeam,
  evolve,
  MAX_WORK_MS,
  newWorkClock,
  type Team,
  toolsForRole,
  workedBy,
} from "@c3code/core"
import { afterEach, describe, expect, it } from "vitest"
import { awakeTime, limitOf } from "../src/app/workLimit.ts"
import { capabilitiesOf } from "../src/runtime/providers/index.ts"
import { isAlive, pause, plan, task, World } from "./harness.ts"
import { type HookWorld, setup } from "./hookWorld.ts"

const context = { capabilities: capabilitiesOf(), terminals: () => true }
const MIN = 60_000
const at = (minute: number) => new Date(minute * MIN).toISOString()

/** A team whose commands happen at a given minute, counted as the server counts them. */
const timed = () => {
  let clock = newWorkClock
  let team: Team = emptyTeam
  const apply = (minute: number, events: ReadonlyArray<Event>) => {
    for (const event of events) {
      team = evolve(team, event)
      clock = countEvent(clock, event, minute * MIN)
    }
  }
  const attempt = (command: Command, actor: "User" | "System" = "System") =>
    decide(team, { _tag: actor }, command, context)
  const run = (minute: number, command: Command, actor: "User" | "System" = "System") => {
    const decision = attempt(command, actor)
    if (decision._tag === "Rejected") throw new Error(`${command._tag}: ${decision.reason}`)
    apply(minute, decision.events)
    return decision
  }
  return {
    run,
    attempt,
    team: () => team,
    /** Minutes the lead has worked by this minute; null when it is idle. */
    worked: (minute: number) => {
      const ms = workedBy(clock, minute * MIN).lead
      return ms === undefined ? null : ms / MIN
    },
  }
}

const lead = { agentId: "lead", launchId: "l1" }
const started = (runtime: "chat" | "terminal") => {
  const t = timed()
  t.run(0, { _tag: "CreateTeam", goal: "g", lead: "claude", leadRuntime: runtime }, "User")
  t.run(0, { _tag: "BeginLaunch", ...lead, tokenHash: "h", runtime })
  if (runtime === "terminal") t.run(0, { _tag: "BeginTurn", ...lead, turnId: "t1" })
  t.run(0, { _tag: "RecordProcess", ...lead, pid: 1, startTime: "s" })
  return t
}
const inChat = () => {
  const t = started("chat")
  t.run(0, {
    _tag: "RecordReady",
    ...lead,
    sessionId: "s1",
    mcpVersion: "2025-06-18",
    tools: toolsForRole("lead"),
  })
  t.run(0, { _tag: "BeginTurn", ...lead, turnId: "t1" })
  t.run(0, { _tag: "TurnStarted", ...lead, turnId: "t1", providerTurnId: "p1" })
  return t
}
const request = { kind: "command", tool: "Bash", command: "ls", cwd: "/x", reason: null, files: null } as const

describe("what counts as continuous work", () => {
  it("chat: a turn counts, without the time an approval waits; the next turn starts again", () => {
    const t = inChat()
    expect(t.worked(10)).toBe(10)
    t.run(10, { _tag: "RequestApproval", ...lead, key: "k", request })
    expect(t.worked(60)).toBe(10)
    t.run(60, { _tag: "DecideApproval", approvalId: "a1", approve: true, note: null }, "User")
    expect(t.worked(65)).toBe(15)
    t.run(65, { _tag: "TurnEnded", ...lead, turnId: "t1", providerTurnId: "p1", outcome: "completed" })
    expect(t.worked(70)).toBeNull()
    t.run(70, { _tag: "SendToLead", text: "more" }, "User")
    t.run(70, { _tag: "BeginTurn", ...lead, turnId: "t2" })
    expect(t.worked(72)).toBe(2)
  })

  it("terminal: its hooks say when it works; questions there and C3Code's do not count", () => {
    const t = started("terminal")
    const hook = (minute: number, fact: HookFact) =>
      t.run(minute, { _tag: "RecordHook", ...lead, at: at(minute), fact })
    const status = (minute: number, state: "working" | "blocked" | "idle") =>
      t.run(minute, { _tag: "RecordProgramStatus", ...lead, status: { state, kind: null, at: at(minute) } })
    // The trust question: no hook runs yet.
    expect(t.worked(5)).toBeNull()
    status(5, "blocked")
    expect(t.worked(20)).toBe(0)
    hook(20, { _tag: "Prompt", session: "s", prompt: "p" })
    status(20, "working")
    expect(t.worked(30)).toBe(10)
    hook(30, { _tag: "Ask", session: "s", waitingFor: "permission", tool: "Bash" })
    expect(t.worked(90)).toBe(10)
    hook(90, { _tag: "ToolEnd", session: "s", tool: "Bash" })
    expect(t.worked(95)).toBe(15)
    // A question only the program's own report shows.
    status(95, "blocked")
    expect(t.worked(99)).toBe(15)
    status(99, "working")
    expect(t.worked(100)).toBe(16)
    // A guarded command waits in C3Code while the hooks still say "working".
    t.run(100, { _tag: "RequestApproval", ...lead, key: "k", request, ask: { _tag: "Guarded", entry: "ls" } })
    expect(t.worked(200)).toBe(16)
    t.run(200, { _tag: "DecideApproval", approvalId: "a1", approve: false, note: null }, "User")
    expect(t.worked(201)).toBe(17)
    hook(201, { _tag: "TurnEnd", session: "s", prompt: "p", outcome: "completed" })
    expect(t.worked(202)).toBeNull()
    // Work the user gives it in its terminal, with no turn of C3Code's.
    hook(210, { _tag: "Prompt", session: "s", prompt: "p2" })
    expect(t.team().agents.lead?.turn).toBeNull()
    expect(t.worked(213)).toBe(3)
  })

  it("terminal without hooks: only the program's own reports count, and with none nothing does", () => {
    const t = started("terminal")
    expect(t.worked(100)).toBeNull()
    const status = { state: "working", kind: null, at: "2026-01-01T00:00:00.000Z" } as const
    t.run(100, { _tag: "RecordProgramStatus", ...lead, status })
    expect(t.worked(104)).toBe(4)
  })

  it("time the Mac slept is not work", () => {
    const awake = awakeTime(5_000)
    awake.looked(0)
    awake.looked(5_000)
    expect(awake.at(9_000) - awake.at(1_000)).toBe(8_000)
    // It slept for an hour from here, and an event was saved before the first look after it.
    awake.looked(5_000 + 60 * MIN)
    expect(awake.at(5_000 + 60 * MIN) - awake.at(0)).toBe(5_000)
    expect(awake.at(10_000 + 60 * MIN) - awake.at(0)).toBe(10_000)
    expect(awake.at(5_000 + 59 * MIN) - awake.at(0)).toBe(5_000)
  })
})

const stop = (turnId: string | null) => ({ _tag: "StopAtWorkLimit", ...lead, turnId, limitMs: MAX_WORK_MS }) as const

describe("reaching the limit, by rule", () => {
  it("stops the launch, keeps why, and the user's continuing clears it", () => {
    const t = inChat()
    const decision = t.run(30, stop("t1"))
    expect(decision._tag === "Accepted" && decision.intents).toEqual([
      { _tag: "StopLaunch", agentId: "lead", launchId: "l1", pid: 1 },
    ])
    expect(t.team().agents.lead).toMatchObject({ stopRequested: true, workLimit: MAX_WORK_MS })
    expect(t.worked(31)).toBeNull()
    t.run(31, { _tag: "RecordEnd", ...lead, confirmed: true, detail: "" })
    expect(t.team()).toMatchObject({ status: "active", agents: { lead: { process: "stopped" } } })
    t.run(32, { _tag: "ResumeTeam" }, "User")
    expect(t.team().agents.lead).toMatchObject({ process: "requested", stopRequested: false, workLimit: null })
  })

  it("does nothing if the turn ended, another began, or it now waits for the user", () => {
    const t = inChat()
    expect(t.attempt(stop("t0"))._tag).toBe("Rejected")
    expect(t.attempt(stop(null))._tag).toBe("Rejected")
    t.run(30, { _tag: "RequestApproval", ...lead, key: "k", request })
    expect(t.attempt(stop("t1"))._tag).toBe("Rejected")
    expect(t.attempt(stop("t1"), "User")._tag).toBe("Rejected")
  })
})

const atWork = async (h: HookWorld) => {
  await h.w.begin()
  await h.w.untilTeam("the worker running", (t) => t.agents["w-api"]?.process === "running")
  await h.hook("UserPromptSubmit", { prompt_id: "p1" })
  return h.w.untilTeam("the worker working", (t) => h.worker(t).activity?.state === "working")
}

describe("workLimitMinutes in the config", () => {
  it.each([
    [undefined, 30 * 60_000],
    [1, 60_000],
    [90, 90 * 60_000],
    [1440, 24 * 60 * 60_000],
    [0, null],
    [1.5, null],
    [1441, null],
    ["60", null],
    [null, null],
  ])("%j is %j ms", (minutes, ms) => expect(limitOf(minutes)).toBe(ms))
})

describe("reaching the limit, on a running server", () => {
  let w: World | undefined
  afterEach(async () => {
    await w?.cleanup()
    w = undefined
  })

  it("chat: stops that worker only, and it can be continued", async () => {
    w = new World({ plan: plan([task("api")], null), behavior: { api: { hang: true } } })
    await w.start({ workLimitMs: 2_000 })
    await w.begin()
    const { agents } = await w.untilTeam("the worker in a turn", (t) => t.agents["w-api"]?.turn?.phase === "active")
    const pid = agents["w-api"]!.pid!
    const stopped = await w.untilTeam("the worker stopped", (t) => t.agents["w-api"]?.process === "stopped")
    expect(stopped).toMatchObject({
      status: "active",
      agents: { lead: { process: "running" }, "w-api": { workLimit: 2_000 } },
    })
    expect(await isAlive(pid)).toBe(false)
    expect((await w.user({ _tag: "ResumeTeam" })).status).toBe(200)
    await w.untilTeam("the worker again", (t) => t.agents["w-api"]?.process === "running")
  }, 60_000)

  it("terminal: a restart goes on counting, and the count then stops the program", async () => {
    const h = await setup("claude", { workLimitMs: 6_000 })
    const before = h.worker(await atWork(h))
    await pause(2_500)
    await h.w.killServer()
    await pause(3_500)
    await h.w.start(h.server)
    const since = Date.now()
    const stopped = await h.w.untilTeam("the worker stopped", (t) => h.worker(t).process === "stopped")
    // Started again from nothing, it would have had 6 seconds more.
    expect(Date.now() - since).toBeLessThan(5_000)
    expect(h.worker(stopped)).toMatchObject({ launchId: before.launchId, workLimit: 6_000 })
    // The chat lead ended with the server, so the team waits for the user: the limit holds all the same.
    expect(stopped.status).toBe("interrupted")
    await h.w.user({ _tag: "ResumeTeam" })
    const again = await h.w.untilTeam("the worker again", (t) => h.worker(t).process === "running")
    expect(h.worker(again).workLimit).toBeNull()
  }, 60_000)

  it("terminal: the time a question waits there does not count", async () => {
    const h = await setup("claude", { workLimitMs: 4_000 })
    await atWork(h)
    await h.hook("PreToolUse", { tool_name: "AskUserQuestion", tool_input: {} })
    await h.w.untilTeam("the question", (t) => h.worker(t).activity?.state === "waiting")
    await pause(6_000)
    const team = await h.w.team()
    expect(h.worker(team)).toMatchObject({ process: "running", stopRequested: false })
  }, 60_000)
})
