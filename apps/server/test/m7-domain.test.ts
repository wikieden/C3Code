/**
 * M7 plan 3.3: the user commands the interface needs that M5 and M6 did not have. Pure
 * rules: `decide`, `evolve` and the outbox intents they ask for.
 */
import { describe, expect, it } from "vitest"
import type { Actor, Capabilities, Command, Plan } from "@c3code/contracts"
import { decide, emptyTeam, evolve, intentsFor, type Team, toolsForRole } from "../src/domain/index.ts"
import { capabilitiesOf } from "../src/runtime/chat/adapters.ts"
import { plan, task } from "./harness.ts"

const leadOnly: Capabilities = { ...capabilitiesOf()("sim-a"), roles: ["lead"] }
const context = { capabilities: capabilitiesOf({ "sim-a": leadOnly }) }

const user: Actor = { _tag: "User" }
const system: Actor = { _tag: "System" }
const as = (agentId: string): Actor => ({ _tag: "Agent", agentId, launchId: `launch-${agentId}` })

const decideOk = (team: Team, actor: Actor, command: Command) => {
  const decision = decide(team, actor, command, context)
  if (decision._tag === "Rejected") throw new Error(decision.reason)
  return decision
}
const apply = (team: Team, actor: Actor, command: Command) => decideOk(team, actor, command).events.reduce(evolve, team)
const reason = (team: Team, actor: Actor, command: Command) => {
  const decision = decide(team, actor, command, context)
  return decision._tag === "Rejected" ? decision.reason : "accepted"
}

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
const turn = (team: Team, agentId: string) =>
  apply(prepare(team, agentId), system, {
    _tag: "BeginTurn",
    agentId,
    launchId: `launch-${agentId}`,
    turnId: `turn-${agentId}`,
  })

// The lead is sim-b here: sim-a may only lead in this context, so it cannot take a task.
const created = turn(apply(emptyTeam, user, { _tag: "CreateTeam", goal: "g", lead: "sim-b" }), "lead")
const proposed = (next: Plan) => apply(created, as("lead"), { _tag: "ProposePlan", plan: next })

const approveWith = (providers: Record<string, "sim-a" | "sim-b">, approveIt = true): Command => ({
  _tag: "DecidePlan",
  version: 1,
  approve: approveIt,
  note: approveIt ? null : "no",
  providers,
})

describe("M7 3.3: choosing another agent for a task when approving", () => {
  const two = plan([task("api", "sim-b"), task("ui", "sim-b")])

  it("works to the plan with the agents the user chose, and tells the lead", () => {
    const team = apply(proposed(two), user, {
      _tag: "DecidePlan",
      version: 1,
      approve: true,
      note: null,
      providers: { ui: "sim-b", api: "sim-b" },
    })
    expect(team.approved?.plan.tasks.map((t) => [t.taskId, t.provider])).toEqual([
      ["api", "sim-b"],
      ["ui", "sim-b"],
    ])
    const told = team.messages.find((m) => m.kind === "plan-approved")
    expect(told?.body).toMatchObject({ providers: { ui: "sim-b", api: "sim-b" } })
  })

  it("starts the task's worker on the chosen agent", () => {
    const chosen = { ...capabilitiesOf()("codex") }
    const withCodex = { capabilities: capabilitiesOf({ "sim-a": leadOnly, codex: chosen }) }
    const decision = decide(
      proposed(two),
      user,
      { _tag: "DecidePlan", version: 1, approve: true, note: null, providers: { api: "codex" } },
      withCodex,
    )
    if (decision._tag === "Rejected") throw new Error(decision.reason)
    let team = decision.events.reduce(evolve, proposed(two))
    const assigned = decide(team, as("lead"), { _tag: "AssignTask", taskId: "api" }, withCodex)
    if (assigned._tag === "Rejected") throw new Error(assigned.reason)
    team = assigned.events.reduce(evolve, team)
    expect(team.agents["w-api"]?.provider).toBe("codex")
    expect(team.approved?.plan.tasks.find((t) => t.taskId === "ui")?.provider).toBe("sim-b")
  })

  it("refuses an agent that cannot work, a task the plan lacks, and a change while declining", () => {
    const base = proposed(two)
    expect(reason(base, user, approveWith({ api: "sim-a" }))).toBe("sim-a cannot be a worker")
    expect(reason(base, user, approveWith({ other: "sim-b" }))).toBe("the plan has no task other")
    expect(reason(base, user, approveWith({ api: "sim-b" }, false))).toBe("agents can be changed only when approving")
  })
})

describe("M7 3.3: messages", () => {
  it("sends a message to a worker and the same text to the lead", () => {
    let team = apply(proposed(plan([task("api")])), user, { _tag: "DecidePlan", version: 1, approve: true, note: null })
    team = apply(team, as("lead"), { _tag: "AssignTask", taskId: "api" })
    const before = team.messages.length
    team = apply(team, user, { _tag: "SendToAgent", agentId: "w-api", text: "use the existing helper" })
    expect(team.messages.slice(before).map((m) => [m.to, m.kind, m.body])).toEqual([
      ["w-api", "user", { text: "use the existing helper" }],
      ["lead", "user", { text: "use the existing helper", sentTo: "w-api" }],
    ])
    expect(reason(team, user, { _tag: "SendToAgent", agentId: "lead", text: "x" })).toContain("SendToLead")
    expect(reason(team, user, { _tag: "SendToAgent", agentId: "nobody", text: "x" })).toBe("no such agent")
  })

  it("edits or deletes a queued message of the user's, and nothing that started to be sent", () => {
    // The lead is in a turn, so the user's message queues.
    let team = apply(created, user, { _tag: "SendToLead", text: "first" })
    const queued = team.messages.at(-1)!
    expect(queued.delivery).toBe("queued")
    team = apply(team, user, { _tag: "EditQueuedMessage", messageId: queued.id, text: "first, edited" })
    expect(team.messages.at(-1)).toMatchObject({ body: { text: "first, edited" }, delivery: "queued" })
    team = apply(team, user, { _tag: "DeleteQueuedMessage", messageId: queued.id })
    expect(team.messages.at(-1)?.delivery).toBe("deleted")
    // Deleted, it can no longer be changed or sent again.
    expect(reason(team, user, { _tag: "EditQueuedMessage", messageId: queued.id, text: "x" })).toContain(
      "not started to be sent",
    )
    expect(reason(team, user, { _tag: "ResendMessage", messageId: queued.id })).toContain("unsent or unknown")
    // The goal went out with the lead's turn; it is not the user's to change now.
    const goal = team.messages[0]!
    expect(reason(team, user, { _tag: "DeleteQueuedMessage", messageId: goal.id })).toContain(
      "only the user's own messages",
    )
  })

  it("never sends a deleted message with the lead's next turn", () => {
    let team = prepare(apply(emptyTeam, user, { _tag: "CreateTeam", goal: "g", lead: "sim-b" }), "lead")
    team = apply(team, system, { _tag: "BeginTurn", agentId: "lead", launchId: "launch-lead", turnId: "t1" })
    team = apply(team, system, {
      _tag: "TurnStarted",
      agentId: "lead",
      launchId: "launch-lead",
      turnId: "t1",
      providerTurnId: "p1",
    })
    team = apply(team, user, { _tag: "SendToLead", text: "drop me" })
    const id = team.messages.at(-1)!.id
    team = apply(team, user, { _tag: "DeleteQueuedMessage", messageId: id })
    const before = team
    team = apply(team, system, {
      _tag: "TurnEnded",
      agentId: "lead",
      launchId: "launch-lead",
      turnId: "t1",
      providerTurnId: "p1",
      outcome: "completed",
    })
    expect(intentsFor(before, team).filter((i) => i._tag === "SendTurn")).toEqual([])
  })
})

const working = () => {
  let team = apply(proposed(plan([task("api"), task("ui")])), user, {
    _tag: "DecidePlan",
    version: 1,
    approve: true,
    note: null,
  })
  team = apply(team, as("lead"), { _tag: "AssignTask", taskId: "api" })
  team = apply(team, as("lead"), { _tag: "AssignTask", taskId: "ui" })
  return turn(turn(team, "w-api"), "w-ui")
}

describe("M7 3.3: stopping one agent", () => {
  it("stops that agent's launch only; the team and the other agents carry on", () => {
    const team = working()
    const decision = decideOk(team, user, { _tag: "StopAgent", agentId: "w-api" })
    const after = decision.events.reduce(evolve, team)
    expect(after.status).toBe("active")
    expect(after.agents["w-api"]?.stopRequested).toBe(true)
    expect(decision.intents).toEqual([{ _tag: "StopLaunch", agentId: "w-api", launchId: "launch-w-api", pid: 10 }])

    // Its processes are confirmed gone: stopped, while the other worker is still running.
    const ended = apply(after, system, {
      _tag: "RecordEnd",
      agentId: "w-api",
      launchId: "launch-w-api",
      confirmed: true,
      detail: "",
    })
    expect(ended.agents["w-api"]?.process).toBe("stopped")
    expect(ended.agents["w-ui"]?.process).toBe("running")
    expect(ended.status).toBe("active")

    // The user continues it: a new launch, no longer marked stopped.
    const resumed = apply(ended, user, { _tag: "ResumeTeam" })
    expect(resumed.agents["w-api"]).toMatchObject({ process: "requested", stopRequested: false })
  })

  it("holds the agent's queued messages instead of sending them", () => {
    let team = working()
    team = apply(team, user, { _tag: "SendToAgent", agentId: "w-api", text: "later" })
    team = apply(team, user, { _tag: "StopAgent", agentId: "w-api" })
    team = apply(team, system, {
      _tag: "RecordEnd",
      agentId: "w-api",
      launchId: "launch-w-api",
      confirmed: true,
      detail: "",
    })
    const mine = team.messages.filter((m) => m.to === "w-api" && m.kind === "user")
    expect(mine.map((m) => m.delivery)).toEqual(["unsent"])
  })

  it("ends an agent that never started at once, and refuses the lead", () => {
    let team = apply(proposed(plan([task("api")])), user, { _tag: "DecidePlan", version: 1, approve: true, note: null })
    team = apply(team, as("lead"), { _tag: "AssignTask", taskId: "api" })
    team = apply(team, user, { _tag: "StopAgent", agentId: "w-api" })
    expect(team.agents["w-api"]?.process).toBe("stopped")
    expect(reason(team, user, { _tag: "StopAgent", agentId: "lead" })).toBe("to stop the lead, stop the team")
    // Stopping it again does nothing.
    expect(decideOk(team, user, { _tag: "StopAgent", agentId: "w-api" }).events).toEqual([])
  })
})
