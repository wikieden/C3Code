/**
 * O3: the team rules for terminal launches. A first turn is begun before the program starts
 * (it rides on the command line); a terminal launch is ready once its program runs; after a
 * restart, launches whose program still runs are kept, and the team goes on only if every
 * agent at work was kept.
 */
import * as Schema from "effect/Schema"
import { describe, expect, it } from "vitest"
import { type Actor, type Command, Event, StrictParse } from "@c3code/contracts"
import { decide, emptyTeam, evolve, type Team } from "@c3code/core"
import { capabilitiesOf } from "../src/runtime/providers/index.ts"

const context = { capabilities: capabilitiesOf() }
const user: Actor = { _tag: "User" }
const system: Actor = { _tag: "System" }

const run = (team: Team, actor: Actor, command: Command) => decide(team, actor, command, context)
const apply = (team: Team, actor: Actor, command: Command) => {
  const decision = run(team, actor, command)
  if (decision._tag === "Rejected") throw new Error(decision.reason)
  return decision.events.reduce(evolve, team)
}
const reason = (team: Team, actor: Actor, command: Command) => {
  const decision = run(team, actor, command)
  return decision._tag === "Rejected" ? decision.reason : null
}

const launchId = "launch-lead"
const lead = { agentId: "lead", launchId } as const
const created = apply(emptyTeam, user, { _tag: "CreateTeam", goal: "g", lead: "sim-a" })
const starting = (runtime: "chat" | "terminal") =>
  apply(created, system, { _tag: "BeginLaunch", ...lead, tokenHash: "h", runtime })
/** A terminal launch whose program runs with its first turn. */
const working = () => {
  let team = apply(starting("terminal"), system, { _tag: "BeginTurn", ...lead, turnId: "t1" })
  team = apply(team, system, { _tag: "RecordProcess", ...lead, pid: 10, startTime: "s" })
  return apply(team, system, { _tag: "TurnStarted", ...lead, turnId: "t1", providerTurnId: "t1" })
}

const processRuns = (runtime: "chat" | "terminal") =>
  apply(starting(runtime), system, { _tag: "RecordProcess", ...lead, pid: 10, startTime: "s" }).agents.lead

describe("O3: terminal launches in the rules", () => {
  it("begins a terminal launch's first turn before its program runs, and only that one", () => {
    expect(reason(starting("chat"), system, { _tag: "BeginTurn", ...lead, turnId: "t1" })).toBe(
      "this agent is not active",
    )
    const begun = apply(starting("terminal"), system, { _tag: "BeginTurn", ...lead, turnId: "t1" })
    expect(begun.agents.lead).toMatchObject({ runtime: "terminal", process: "starting", turn: { phase: "sending" } })
    expect(begun.messages.map((m) => m.delivery)).toEqual(["sending"])
    expect(reason(begun, system, { _tag: "BeginTurn", ...lead, turnId: "t2" })).toBe("this agent is not active")
  })

  it("a terminal launch is ready once its program runs; a chat launch waits for its checks", () => {
    expect(processRuns("terminal")).toMatchObject({ process: "running", ready: true })
    expect(processRuns("chat")).toMatchObject({ process: "running", ready: false })
    expect(working().messages.map((m) => m.delivery)).toEqual(["delivered"])
  })

  it("a program that never started ends its turn as not sent", () => {
    let team = apply(starting("terminal"), system, { _tag: "BeginTurn", ...lead, turnId: "t1" })
    team = apply(team, system, {
      _tag: "TurnEnded",
      ...lead,
      turnId: "t1",
      providerTurnId: null,
      outcome: "failed",
    })
    team = apply(team, system, { _tag: "RecordEnd", ...lead, confirmed: true, detail: "x" })
    expect(team.messages.map((m) => m.delivery)).toEqual(["unsent"])
  })

  it("after a restart, a kept launch goes on as it was, and the team with it", () => {
    const team = apply(working(), system, { _tag: "Recover", kept: [launchId] })
    expect(team.status).toBe("active")
    expect(team.agents.lead).toMatchObject({ process: "running", turn: { id: "t1", phase: "active" } })
    // Without it, the launch ended with the server, as before O3.
    const lost = apply(working(), system, { _tag: "Recover" })
    expect(lost.status).toBe("interrupted")
    expect(lost.agents.lead?.process).toBe("unknown")
    // A kept id that is not this launch's keeps nothing.
    expect(apply(working(), system, { _tag: "Recover", kept: ["other"] }).status).toBe("interrupted")
  })

  it("decodes launches saved before O3 as chat launches", () => {
    const decode = Schema.decodeUnknownSync(Event)
    const old = decode({ _tag: "LaunchStarting", agentId: "lead", launchId, tokenHash: "h" }, StrictParse)
    expect(evolve(created, old).agents.lead?.runtime).toBe("chat")
    expect(() => decode({ _tag: "LaunchStarting", agentId: "lead", launchId, tokenHash: "h", runtime: "x" })).toThrow()
  })
})
