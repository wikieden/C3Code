import { describe, expect, it } from "vitest"
import type { Actor, Command, Plan } from "@c3code/contracts"
import { decide, emptyTeam, evolve, type Team, toolsForRole } from "../src/domain/index.ts"
import { plan, task } from "./harness.ts"
import { capabilitiesOf } from "../src/runtime/chat/adapters.ts"
const context = { capabilities: capabilitiesOf() }

const user: Actor = { _tag: "User" }
const system: Actor = { _tag: "System" }

const apply = (team: Team, actor: Actor, command: Command) => {
  const decision = decide(team, actor, command, context)
  if (decision._tag === "Rejected") throw new Error(decision.reason)
  return decision.events.reduce(evolve, team)
}
/** Starts an agent and completes its checks, but does not start a turn. */
const prepare = (team: Team, agentId: string) => {
  const launchId = `launch-${agentId}`
  const starting = apply(team, system, { _tag: "BeginLaunch", agentId, launchId, tokenHash: "h" })
  const running = apply(starting, system, { _tag: "RecordProcess", agentId, launchId, pid: 10, startTime: "t" })
  return apply(running, system, {
    _tag: "RecordReady",
    agentId,
    launchId,
    sessionId: `session-${agentId}`,
    tools: toolsForRole(running.agents[agentId]!.role),
    mcpVersion: "2025-06-18",
  })
}
const launch = (team: Team, agentId: string) =>
  apply(prepare(team, agentId), system, {
    _tag: "BeginTurn",
    agentId,
    launchId: `launch-${agentId}`,
    turnId: `turn-${agentId}`,
  })
const as = (agentId: string): Actor => ({ _tag: "Agent", agentId, launchId: `launch-${agentId}` })
const requested = apply(emptyTeam, user, { _tag: "CreateTeam", goal: "g", lead: "sim-a" })
const idle = prepare(requested, "lead")
const created = launch(requested, "lead")
const approve = (team: Team, next: Plan) => {
  const proposed = apply(team, as("lead"), { _tag: "ProposePlan", plan: next })
  return apply(proposed, user, { _tag: "DecidePlan", version: proposed.planVersion, approve: true, note: null })
}
const reason = (team: Team, actor: Actor, command: Command) => {
  const decision = decide(team, actor, command, context)
  return decision._tag === "Rejected" ? decision.reason : "accepted"
}

describe("A3: plans", () => {
  it("counts the reviewer in the limit of three agents", () => {
    const three = [task("a"), task("b"), task("c")]
    expect(reason(created, as("lead"), { _tag: "ProposePlan", plan: plan(three) })).toBe("accepted")
    expect(reason(created, as("lead"), { _tag: "ProposePlan", plan: plan(three, "sim-a") })).toContain("at most 3")
  })

  it("only approves the version that is waiting", () => {
    const first = apply(created, as("lead"), { _tag: "ProposePlan", plan: plan([task("a")]) })
    const second = apply(first, as("lead"), { _tag: "ProposePlan", plan: plan([task("a"), task("b")]) })
    const old: Command = { _tag: "DecidePlan", version: 1, approve: true, note: null }
    expect(reason(second, user, old)).toContain("not the plan version")
    expect(second.approved).toBeNull()
  })

  it("needs approval again before adding a task, and cannot change a started one", () => {
    let team = approve(created, plan([task("a")]))
    team = apply(team, as("lead"), { _tag: "AssignTask", taskId: "a" })
    team = apply(team, as("lead"), { _tag: "ProposePlan", plan: plan([task("a"), task("b")]) })
    expect(reason(team, as("lead"), { _tag: "AssignTask", taskId: "b" })).toContain("not approved")
    const wider = { ...task("a"), scope: ["everything"] }
    expect(reason(team, as("lead"), { _tag: "ProposePlan", plan: plan([wider]) })).toContain("already started")
  })

  it("counts agents from earlier plans, so replacing tasks cannot get around the limit", () => {
    let team = approve(created, plan([task("a"), task("b"), task("c")]))
    for (const taskId of ["a", "b"]) team = apply(team, as("lead"), { _tag: "AssignTask", taskId })
    const next = plan([task("a"), task("b"), task("d"), task("e")])
    expect(reason(team, as("lead"), { _tag: "ProposePlan", plan: next })).toContain("at most 3")
  })
})

it("treats a task named like a built-in property as an ordinary task", () => {
  const team = approve(created, plan([task("constructor")], "sim-a"))
  expect(reason(team, as("lead"), { _tag: "StartReview" })).toContain("no result yet")
})

it("keeps the longest allowed task id valid as an agent id", () => {
  const taskId = "a".repeat(30)
  const team = apply(approve(created, plan([task(taskId)])), as("lead"), { _tag: "AssignTask", taskId })
  expect(Object.keys(team.agents)).toContain(`w-${taskId}`)
})

describe("messages", () => {
  it("holds messages for an agent that has ended, instead of sending them later", () => {
    let team = apply(idle, system, {
      _tag: "RecordEnd",
      agentId: "lead",
      launchId: "launch-lead",
      confirmed: true,
      detail: "",
    })
    expect(team.messages.map((m) => m.delivery)).toEqual(["unsent"])
    team = apply(team, user, { _tag: "SendToLead", text: "hi" })
    expect(team.messages.map((m) => m.delivery)).toEqual(["unsent", "unsent"])
  })

  it("marks a message that may have arrived as unknown", () => {
    let team = apply(idle, system, { _tag: "BeginTurn", agentId: "lead", launchId: "launch-lead", turnId: "t1" })
    expect(team.messages[0]?.delivery).toBe("sending")
    team = apply(team, system, { _tag: "Recover" })
    expect(team.messages[0]?.delivery).toBe("unknown")
    expect(team.agents.lead?.process).toBe("unknown")
    expect(reason(team, user, { _tag: "ResumeTeam" })).toContain("not confirmed")
  })

  it("E3: rejects a different provider id for the current turn, even if an adapter lets it through", () => {
    const turn = { agentId: "lead", launchId: "launch-lead", turnId: "t1" } as const
    let team = apply(idle, system, { _tag: "BeginTurn", ...turn })
    team = apply(team, system, { _tag: "TurnStarted", ...turn, providerTurnId: "p1" })
    expect(reason(team, system, { _tag: "TurnStarted", ...turn, providerTurnId: "p2" })).toContain("different")
    for (const providerTurnId of ["p2", null]) {
      const end: Command = { _tag: "TurnEnded", ...turn, providerTurnId, outcome: "failed" }
      expect(reason(team, system, end)).toContain("different")
    }
    const end: Command = { _tag: "TurnEnded", ...turn, providerTurnId: "p1", outcome: "completed" }
    expect(apply(team, system, end).agents.lead?.turn).toBeNull()
  })

  it("ignores events from an earlier turn or launch", () => {
    const team = apply(idle, system, { _tag: "BeginTurn", agentId: "lead", launchId: "launch-lead", turnId: "t1" })
    const done = { _tag: "TurnEnded", agentId: "lead", providerTurnId: "p1", outcome: "completed" } as const
    expect(reason(team, system, { ...done, launchId: "launch-lead", turnId: "old" })).toContain("current turn")
    expect(reason(team, system, { ...done, launchId: "old", turnId: "t1" })).toContain("earlier launch")
  })
})

const end = (agentId: string, confirmed: boolean): Command => ({
  _tag: "RecordEnd",
  agentId,
  launchId: `launch-${agentId}`,
  confirmed,
  detail: "",
})

it("only shows stopped once no running processes are found for any agent", () => {
  let team = approve(created, plan([task("a")]))
  team = launch(apply(team, as("lead"), { _tag: "AssignTask", taskId: "a" }), "w-a")
  team = apply(team, user, { _tag: "StopTeam" })
  team = apply(team, system, end("lead", true))
  team = apply(team, system, end("w-a", false))
  expect(team.status).toBe("stopping")
  expect(reason(team, user, { _tag: "ResumeTeam" })).toContain("still stopping")
  expect(apply(team, system, end("w-a", true)).status).toBe("stopped")
})

const stoppedLead = (lead: "sim-a" | "claude" | "codex") => {
  const team = prepare(apply(emptyTeam, user, { _tag: "CreateTeam", goal: "g", lead }), "lead")
  const stopping = apply(team, user, { _tag: "StopTeam" })
  return apply(stopping, system, {
    _tag: "RecordEnd",
    agentId: "lead",
    launchId: "launch-lead",
    confirmed: true,
    detail: "",
  })
}
const readyWith = (team: Team, sessionId: string) =>
  decide(
    apply(apply(team, system, { _tag: "BeginLaunch", agentId: "lead", launchId: "again", tokenHash: "h2" }), system, {
      _tag: "RecordProcess",
      agentId: "lead",
      launchId: "again",
      pid: 11,
      startTime: "t2",
    }),
    system,
    {
      _tag: "RecordReady",
      agentId: "lead",
      launchId: "again",
      sessionId,
      tools: toolsForRole("lead"),
      mcpVersion: "2025-06-18",
    },
    context,
  )

it.each(["claude", "codex"] as const)("starts a new %s session, told what happened and the team's state", (lead) => {
  const resumed = apply(stoppedLead(lead), user, { _tag: "ResumeTeam" })
  expect(resumed.agents.lead?.sessionId).toBeNull()
  const body = resumed.messages.at(-1)?.body as Record<string, unknown>
  expect(resumed.messages.at(-1)?.kind).toBe("continue")
  expect(body.session).toBe("new")
  expect(String(body.note)).toContain("new session")
  expect(body).toMatchObject({ goal: "g", pendingPlan: null, answeredQuestions: [], reviewStarted: false })
  // The new session has a new id, and that is expected, not a fault.
  const ready = readyWith(resumed, "a-new-session")
  expect(ready._tag).toBe("Accepted")
  expect(JSON.stringify(ready)).not.toContain("wrong-session")
})

describe("continuing after a stop (plan 4.4)", () => {
  it("still resumes the same session for a simulated agent", () => {
    const resumed = apply(stoppedLead("sim-a"), user, { _tag: "ResumeTeam" })
    expect(resumed.agents.lead?.sessionId).toBe("session-lead")
    expect(resumed.messages.at(-1)?.body).not.toHaveProperty("session")
    expect(JSON.stringify(readyWith(resumed, "a-new-session"))).toContain("wrong-session")
  })
})
