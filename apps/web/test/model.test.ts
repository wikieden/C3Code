import { describe, expect, it } from "vitest"
import type { Capabilities } from "@c3code/contracts"
import { PROVIDERS } from "../fixtures/providers.ts"
import { TEAM, buildScene } from "../fixtures/scenes.ts"
import {
  agentStatus,
  canSendNow,
  choices,
  leadNotices,
  pendingItems,
  planNotices,
  streamItems,
  stripRows,
} from "../src/model/team.ts"

const at = (scene: Parameters<typeof buildScene>[0]) => {
  const world = buildScene(scene)
  return { team: world.snapshot(TEAM).team, entries: world.entries(TEAM), git: world.git(TEAM) }
}

const row = (scene: Parameters<typeof at>[0], id: string) => {
  const s = at(scene)
  return agentStatus(s.team, s.team.agents[id]!, s.git)
}

describe("agent states (ui-design 4.2)", () => {
  it("maps each scene to the states it should show", () => {
    expect(row("working", "w-backend")).toBe("working")
    expect(row("needs", "w-backend")).toBe("needs-you")
    expect(row("waiting-lead", "w-tests")).toBe("waiting-lead")
    expect(row("ready", "w-backend")).toBe("delivered")
    expect(row("stopped", "w-backend")).toBe("stopped")
    expect(row("stopping", "w-backend")).toBe("stopping")
    expect(row("interrupted", "w-backend")).toBe("unknown")
    expect(row("interrupted", "w-tests")).toBe("interrupted")
    expect(row("failed", "w-tests")).toBe("failed")
    expect(row("conflict", "w-backend")).toBe("conflict")
  })

  it("puts agents that need the user first in the strip", () => {
    const s = at("interrupted")
    expect(stripRows(s.team, s.entries, s.git)[0]?.status).toBe("unknown")
  })
})

describe("pending items (one at a time, ui-design 2 and 5)", () => {
  it("keeps the order they arrived in", () => {
    const s = at("needs")
    expect(pendingItems(s.team, s.entries, s.git).map((i) => i.kind)).toEqual(["approval", "question"])
  })

  it("puts an agent whose process state is unknown first", () => {
    const s = at("interrupted")
    const items = pendingItems(s.team, s.entries, s.git)
    expect(items[0]?.kind).toBe("unknown")
  })

  it("drops approvals of a stopped team (they were voided) and lists git items", () => {
    expect(pendingItems(at("stopped").team, at("stopped").entries, null)).toEqual([])
    const c = at("conflict")
    expect(pendingItems(c.team, c.entries, c.git).map((i) => i.kind)).toContain("conflict")
    const o = at("outside")
    expect(pendingItems(o.team, o.entries, o.git).map((i) => i.kind)).toContain("outside")
  })
})

describe("capabilities, not names (M7 plan 2.2)", () => {
  it("offers send-now to no v0.1 agent", () => {
    for (const p of PROVIDERS) expect(canSendNow(p.capabilities)).toBe(false)
  })

  it("lead choices follow the declared roles and availability", () => {
    const lead = choices(PROVIDERS, "lead")
    expect(lead.filter((c) => c.allowed).map((c) => c.entry.provider)).toEqual(["claude", "codex"])
    expect(lead.find((c) => c.entry.provider === "dsh")?.why).toBe("role")
    expect(lead.find((c) => c.entry.provider === "sim-a")?.why).toBe("unavailable")
  })

  it("a provider renamed but declaring cooperative gets the cooperative notice", () => {
    const caps: Capabilities = { ...PROVIDERS[0]!.capabilities, gateStrength: "cooperative" }
    const notices = planNotices(
      { tasks: [{ taskId: "x", goal: "g", scope: [], doneWhen: "d", provider: "claude" }], reviewer: null },
      [{ ...PROVIDERS[0]!, capabilities: caps }],
    )
    expect(notices.map((n) => n.id)).toContain("cooperative-gate")
  })
})

describe("pre-start notices (M7 plan 2.5)", () => {
  it("a plan with dsh lists its five notices; one without does not", () => {
    const dsh = at("plan-dsh").team.pending!.plan
    const ids = planNotices(dsh, PROVIDERS)
      .filter((n) => n.provider === "dsh")
      .map((n) => n.id)
    expect(ids.toSorted()).toEqual(
      ["content-to-deepseek", "cooperative-gate", "every-action-asks", "network-not-sandboxed", "no-resume"].toSorted(),
    )
    const plain = at("plan").team.pending!.plan
    expect(planNotices(plain, PROVIDERS).some((n) => n.provider === "dsh")).toBe(false)
  })

  it("the new-task page always warns that limits are not a spending cap", () => {
    expect(leadNotices(PROVIDERS[0]).map((n) => n.id)).toContain("cost")
  })
})

describe("the conversation", () => {
  it("records each decision once, with the command an approval was for", () => {
    const world = buildScene("needs")
    const team = world.snapshot(TEAM).team
    const approval = team.approvals[0]!
    world.user({
      teamId: TEAM,
      requestId: "r1",
      command: { _tag: "DecideApproval", approvalId: approval.id, approve: false, note: "先别跑" },
    })
    const items = streamItems(world.snapshot(TEAM).team, world.entries(TEAM))
    const decisions = items.filter((i) => i.kind === "decision")
    expect(decisions.map((d) => d.kind === "decision" && d.text)).toEqual(["plan:1:true", "approval:false:w-backend"])
    const last = decisions.at(-1)
    expect(last?.kind === "decision" && last.detail).toBe("pnpm test -- test/auth/login.test.ts")
    expect(last?.kind === "decision" && last.note).toBe("先别跑")
  })
})
