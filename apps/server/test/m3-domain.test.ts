/** M3 approval rules as pure functions: no server, processes or agents. */
import { describe, expect, it } from "vitest"
import type { ApprovalRequest, Command, Event } from "@c3code/contracts"
import { decide, emptyTeam, evolve, type Team } from "../src/domain/index.ts"
import { capabilitiesOf } from "../src/runtime/chat/adapters.ts"
const context = { capabilities: capabilitiesOf() }

const request: ApprovalRequest = { kind: "command", tool: null, command: "ls", cwd: "/w", reason: null, files: null }
const launch = { agentId: "w-api", launchId: "L1" }
const system = { _tag: "System" } as const
const user = { _tag: "User" } as const

/** A team whose worker is running, ready, and in a turn when `inTurn` is true. */
const teamWith = (inTurn: boolean, provider: "sim-a" | "sim-b" = "sim-b"): Team => {
  const events: Array<Event> = [
    { _tag: "TeamCreated", goal: "g", lead: "sim-a" },
    {
      _tag: "AgentRequested",
      agentId: "w-api",
      role: "worker",
      provider,
      taskId: "api",
      capabilities: context.capabilities(provider),
    },
    { _tag: "LaunchStarting", ...launch, tokenHash: "h" },
    { _tag: "LaunchRunning", ...launch, pid: 1, startTime: "s" },
    { _tag: "LaunchReady", ...launch, sessionId: "s", mcpVersion: "2025-06-18" },
    ...(inTurn
      ? ([
          { _tag: "TurnSending", ...launch, turnId: "t1", messageIds: [] },
          { _tag: "TurnStarted", ...launch, turnId: "t1", providerTurnId: "p1" },
        ] as const)
      : []),
  ]
  return events.reduce(evolve, emptyTeam)
}

const apply = (team: Team, actor: Parameters<typeof decide>[1], command: Command) => {
  const decision = decide(team, actor, command, context)
  if (decision._tag === "Rejected") return { team, rejected: decision.reason }
  return { team: decision.events.reduce(evolve, team), rejected: null, result: decision.result }
}

const ask = (team: Team, key = "k1") => apply(team, system, { _tag: "RequestApproval", ...launch, key, request })

describe("approval rules", () => {
  it("refuses a request outside a turn C3Code started", () => {
    expect(ask(teamWith(false)).rejected).toContain("has not started a turn")
  })

  it("saves a repeated request once", () => {
    const first = ask(teamWith(true))
    const again = ask(first.team)
    expect(again.result).toEqual({ approvalId: "a1" })
    expect(again.team.approvals).toHaveLength(1)
  })

  it("lets only the user decide, once", () => {
    const { team } = ask(teamWith(true))
    const command = { _tag: "DecideApproval", approvalId: "a1", approve: true, note: null } as const
    expect(apply(team, { _tag: "Agent", ...launch }, command).rejected).toBe("this role cannot do that")
    expect(apply(team, system, command).rejected).toBe("not a system command")
    const decided = apply(team, user, command)
    expect(decided.team.approvals[0]!.state).toBe("approved")
    expect(apply(decided.team, user, command).rejected).toContain("not waiting")
  })

  it("counts an action as done only if it was approved", () => {
    const { team } = ask(teamWith(true))
    const denied = apply(team, user, { _tag: "DecideApproval", approvalId: "a1", approve: false, note: null })
    expect(apply(denied.team, system, { _tag: "RecordActionDone", ...launch, key: "k1" }).rejected).toContain(
      "not approved",
    )
  })

  it("queues the note only for a provider whose reply cannot carry it", () => {
    const decline = { _tag: "DecideApproval", approvalId: "a1", approve: false, note: "No." } as const
    const codexLike = apply(ask(teamWith(true, "sim-b")).team, user, decline).team
    const claudeLike = apply(ask(teamWith(true, "sim-a")).team, user, decline).team
    expect(codexLike.messages.map((m) => m.kind)).toEqual(["approval-denied"])
    expect(claudeLike.messages).toEqual([])
  })
})
