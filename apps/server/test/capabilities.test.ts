/**
 * M5 pass criterion 5: behavior follows what each adapter declares, never the provider's
 * name. The rules run a whole team with made-up provider names; the server follows changed
 * declarations; dsh can only be a worker; and the rules and the store never name a provider.
 */
import { readdirSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import type { Actor, Capabilities, Command, Provider } from "@c3code/contracts"
import { capabilitiesOf } from "../src/adapters.ts"
import { decide, emptyTeam, evolve, type Team, toolsForRole } from "../src/domain/index.ts"
import { plan, task, World } from "./harness.ts"

const user: Actor = { _tag: "User" }
const system: Actor = { _tag: "System" }

/** Two made-up providers: one like Claude, one like an ACP worker. */
const LEADER = "made-up-leader" as Provider
const HELPER = "made-up-helper" as Provider
const DECLARED: Readonly<Record<string, Capabilities>> = {
  [LEADER]: {
    resumesSession: true,
    midTurnMessages: "unused",
    approvalKinds: ["command", "file-change"],
    denyNoteInReply: true,
    gateStrength: "full",
    roles: ["lead", "worker", "reviewer"],
  },
  [HELPER]: {
    resumesSession: false,
    midTurnMessages: "unsupported",
    approvalKinds: ["command", "file-change", "tool"],
    denyNoteInReply: false,
    gateStrength: "cooperative",
    roles: ["worker"],
  },
}
const context = {
  capabilities: (provider: Provider) => {
    const declared = DECLARED[provider]
    if (declared === undefined) throw new Error(`no declaration for ${provider}`)
    return declared
  },
}

const apply = (team: Team, actor: Actor, command: Command) => {
  const decision = decide(team, actor, command, context)
  if (decision._tag === "Rejected") throw new Error(`${command._tag}: ${decision.reason}`)
  return { team: decision.events.reduce(evolve, team), result: decision.result }
}
const as = (agentId: string): Actor => ({ _tag: "Agent", agentId, launchId: `launch-${agentId}` })

/** Starts an agent, records it ready and starts its first turn, as the supervisor does. */
const run = (team: Team, agentId: string) => {
  const launchId = `launch-${agentId}`
  let next = apply(team, system, { _tag: "BeginLaunch", agentId, launchId, tokenHash: "h" }).team
  next = apply(next, system, { _tag: "RecordProcess", agentId, launchId, pid: 10, startTime: "t" }).team
  next = apply(next, system, {
    _tag: "RecordReady",
    agentId,
    launchId,
    sessionId: `session-${agentId}`,
    tools: toolsForRole(next.agents[agentId]!.role),
    mcpVersion: "2025-06-18",
  }).team
  return apply(next, system, { _tag: "BeginTurn", agentId, launchId, turnId: `turn-${agentId}` }).team
}
describe("criterion 5: the rules follow declarations", () => {
  it("run a team from plan to review with made-up provider names", () => {
    let team = apply(emptyTeam, user, { _tag: "CreateTeam", goal: "g", lead: LEADER }).team
    team = run(team, "lead")
    const proposed = apply(team, as("lead"), {
      _tag: "ProposePlan",
      plan: plan([{ ...task("api"), provider: HELPER as never }], LEADER as never),
    })
    team = apply(proposed.team, user, { _tag: "DecidePlan", version: 1, approve: true, note: null }).team
    team = apply(team, as("lead"), { _tag: "AssignTask", taskId: "api" }).team
    expect(team.agents["w-api"]!.capabilities).toEqual(DECLARED[HELPER])
    team = run(team, "w-api")

    // The helper cannot take a note in its reply, so the note becomes its next message.
    const request = { kind: "tool", tool: "fetch", command: null, cwd: null, reason: null, files: null } as const
    const asked = apply(team, system, {
      _tag: "RequestApproval",
      agentId: "w-api",
      launchId: "launch-w-api",
      key: "k1",
      request,
    })
    const approvalId = (asked.result as { approvalId: string }).approvalId
    team = apply(asked.team, user, { _tag: "DecideApproval", approvalId, approve: false, note: "Not that." }).team
    expect(team.messages.filter((m) => m.kind === "approval-denied").map((m) => m.to)).toEqual(["w-api"])

    team = apply(team, as("w-api"), { _tag: "SubmitResult", summary: "done" }).team
    team = apply(team, as("lead"), { _tag: "StartReview" }).team
    expect(team.agents.reviewer!.provider).toBe(LEADER)
    team = run(team, "reviewer")
    team = apply(team, as("reviewer"), { _tag: "SubmitReview", verdict: "no-issues", summary: "ok" }).team
    expect(team.review).toEqual({ verdict: "no-issues", summary: "ok" })
  })

  it("refuse a role an adapter does not declare", () => {
    const reason = (command: Command, team: Team = emptyTeam) => {
      const decision = decide(team, user, command, context)
      return decision._tag === "Rejected" ? decision.reason : "accepted"
    }
    expect(reason({ _tag: "CreateTeam", goal: "g", lead: HELPER })).toContain("cannot be the lead")
    const team = run(apply(emptyTeam, user, { _tag: "CreateTeam", goal: "g", lead: LEADER }).team, "lead")
    const propose = (reviewer: Provider) =>
      decide(
        team,
        as("lead"),
        { _tag: "ProposePlan", plan: plan([{ ...task("api"), provider: HELPER as never }], reviewer as never) },
        context,
      )
    expect(propose(HELPER)).toMatchObject({
      _tag: "Rejected",
      reason: expect.stringContaining("cannot be the reviewer"),
    })
    expect(propose(LEADER)._tag).toBe("Accepted")
  })

  it("dsh, as declared, is a worker only (v0.1 decision 4)", () => {
    const real = { capabilities: capabilitiesOf() }
    const created = decide(emptyTeam, user, { _tag: "CreateTeam", goal: "g", lead: "dsh" }, real)
    expect(created).toMatchObject({ _tag: "Rejected", reason: "dsh cannot be the lead" })
    expect(real.capabilities("dsh")).toMatchObject({
      roles: ["worker"],
      gateStrength: "cooperative",
      resumesSession: false,
    })
  })
})

describe("criterion 5: the server follows declarations", () => {
  let world: World | null = null
  afterEach(async () => {
    await world?.cleanup()
    world = null
  })

  it("refuses a lead whose declaration says it cannot lead", async () => {
    world = new World({ plan: plan([task("api")]) })
    await world.start({ capabilityOverrides: { "sim-a": { ...capabilitiesOf()("sim-a"), roles: ["worker"] } } })
    const created = await world.user({ _tag: "CreateTeam", goal: "g", lead: "sim-a" })
    expect(created.body.rejected).toBe("sim-a cannot be the lead")
    const providers = await world.user({ _tag: "CreateTeam", goal: "g", lead: "sim-b" })
    expect(providers.status).toBe(200)
  })
})

describe("criterion 5: no provider names in the rules", () => {
  const src = resolve(import.meta.dirname, "../src")
  // The rules and what carries them out. supervisor/ starts the agents, so it may name them.
  const folders = ["domain", "outbox", "approvals", "store", "git"]
  const files = ["TeamStore.ts", ...folders.flatMap((d) => readdirSync(join(src, d)).map((f) => `${d}/${f}`))]
  it("scans every folder of rules", () => {
    expect(files.filter((f) => f.startsWith("domain/")).length).toBeGreaterThan(0)
    expect(files.filter((f) => f.startsWith("outbox/")).length).toBeGreaterThan(0)
    expect(files.filter((f) => f.startsWith("approvals/")).length).toBeGreaterThan(0)
    expect(files.filter((f) => f.startsWith("git/")).length).toBeGreaterThan(0)
  })
  it.each(files)("%s names no provider", (file) => {
    const text = readFileSync(join(src, file), "utf8")
    for (const name of ["claude", "codex", "dsh", "sim-a", "sim-b", "antigravity"]) {
      expect([file, name, new RegExp(`\\b${name}\\b`, "i").test(text)]).toEqual([file, name, false])
    }
  })
})
