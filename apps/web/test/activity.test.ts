/** O4: what the interface says about an agent in a terminal (src/model/activity.ts). */
import { describe, expect, it } from "vitest"
import { HOOK_SILENCE_MS, type HookFact, type ProgramStatus } from "@c3code/contracts"
import { buildScene, TEAM } from "../fixtures/scenes.ts"
import {
  ASK_SETTLES_MS,
  canMarkIdle,
  holding,
  nextActivityChange,
  queuedFor,
  terminalState,
} from "../src/model/activity.ts"
import { agentStatus, pendingItems, stripRows } from "../src/model/team.ts"

const AT = Date.UTC(2026, 11, 8)
const iso = (after: number) => new Date(AT + after).toISOString()

const terminal = (scene: Parameters<typeof buildScene>[0] = "terminal") => {
  const w = buildScene(scene)
  const team = () => w.snapshot(TEAM).team
  const agent = () => team().agents["w-backend"]!
  const launch = { agentId: "w-backend", launchId: agent().launchId! }
  const state = (after: number) => terminalState(agent(), AT + after)!
  return {
    w,
    team,
    agent,
    state,
    hook: (fact: HookFact, after = 0) => w.system(TEAM, { _tag: "RecordHook", ...launch, at: iso(after), fact }),
    reports: (says: ProgramStatus["state"], kind: ProgramStatus["kind"], after = 0) =>
      w.system(TEAM, { _tag: "RecordProgramStatus", ...launch, status: { state: says, kind, at: iso(after) } }),
    draft: () => w.system(TEAM, { _tag: "RecordDraft", ...launch }),
    status: (after: number) => agentStatus(team(), agent(), AT + after),
    items: (after: number) => pendingItems(team(), w.entries(TEAM), AT + after).map((i) => i.kind),
  }
}
const ask: HookFact = { _tag: "Ask", session: "s1", waitingFor: "permission", tool: "Bash" }
const stop: HookFact = { _tag: "TurnEnd", session: "s1", prompt: "p1", outcome: "completed" }

describe("an agent in a terminal (O4)", () => {
  it("an agent in chat has no terminal state", () => {
    const { w } = terminal("working")
    expect(terminalState(w.snapshot(TEAM).team.agents["w-backend"]!, AT)).toBeNull()
    expect(stripRows(w.snapshot(TEAM).team, w.entries(TEAM), AT).every((r) => r.terminal === null)).toBe(true)
  })

  it("a question counts for the user only after it has stayed open, so one its CLI approves itself never does", () => {
    const t = terminal()
    t.hook(ask)
    expect(t.state(0)).toMatchObject({ state: "waiting", waitingFor: "permission", tool: "Bash", source: "hook" })
    expect([t.status(ASK_SETTLES_MS - 1), t.items(ASK_SETTLES_MS - 1)]).toEqual(["working", []])
    // The page looks again at that moment, without any new report.
    expect(nextActivityChange([t.team()], AT)).toBe(AT + ASK_SETTLES_MS)
    expect([t.status(ASK_SETTLES_MS), t.items(ASK_SETTLES_MS)]).toEqual(["needs-you", ["in-terminal"]])
    t.hook({ _tag: "ToolEnd", session: "s1", tool: "Bash" }, 10_000)
    expect([t.status(60_000), t.items(60_000)]).toEqual(["working", []])
  })

  it("an agent whose turn ended is idle, not working", () => {
    const t = terminal()
    expect(t.status(0)).toBe("working")
    t.hook(stop)
    expect(t.status(0)).toBe("idle")
    expect(holding(t.agent(), t.state(0))).toBeNull()
    expect(canMarkIdle(t.agent(), t.state(0), AT)).toBe(false)
  })

  it("says why a message waits, and offers to say the program is idle only where that can be true", () => {
    const t = terminal()
    t.w.user({
      teamId: TEAM,
      requestId: "m1",
      command: { _tag: "SendToAgent", agentId: "w-backend", text: "one more thing" },
    })
    expect(queuedFor(t.team(), t.agent())).toBe(1)
    t.hook({ _tag: "Prompt", session: "s1", prompt: "p2" })
    expect(holding(t.agent(), t.state(0))).toBe("working")
    const offered = (after: number) => canMarkIdle(t.agent(), t.state(after), AT + after)
    expect([offered(0), offered(HOOK_SILENCE_MS + 60_000)]).toEqual([false, true])
    t.hook(ask, 1000)
    expect(holding(t.agent(), t.state(1000))).toBe("question")
    expect(offered(HOOK_SILENCE_MS * 2)).toBe(false)
    t.draft()
    t.hook({ ...stop, prompt: null }, 2000)
    expect(holding(t.agent(), t.state(2000))).toBe("draft")
    expect(offered(2000)).toBe(true)
  })

  it("after an interruption, waits until the user goes on with it, here or in the terminal", () => {
    const t = terminal()
    t.hook({ ...stop, outcome: "interrupted" })
    expect(holding(t.agent(), t.state(0))).toBe("paused")
    expect(canMarkIdle(t.agent(), t.state(0), AT)).toBe(false)
    t.hook({ _tag: "Prompt", session: "s1", prompt: "p2" })
    expect([t.agent().paused, holding(t.agent(), t.state(0))]).toEqual([null, "working"])
  })

  it("without hooks, shows the terminal's own report as that, and never types by itself", () => {
    const t = terminal("terminal-no-hooks")
    expect(t.state(0)).toMatchObject({ state: "unknown", source: "none", at: null })
    t.reports("blocked", "permission")
    expect(t.state(0)).toMatchObject({ state: "waiting", source: "terminal", at: iso(0) })
    expect(canMarkIdle(t.agent(), t.state(0), AT)).toBe(false)
    expect(t.status(ASK_SETTLES_MS)).toBe("needs-you")
    t.reports("idle", null, 5000)
    expect(holding(t.agent(), t.state(5000))).toBe("not-known")
    expect(canMarkIdle(t.agent(), t.state(5000), AT + 5000)).toBe(true)
  })
})
