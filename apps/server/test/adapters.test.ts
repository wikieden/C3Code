import { describe, expect, it } from "vitest"
import type { AgentSignal } from "../src/runtime/chat/adapters.ts"
import { makeAdapter } from "../src/runtime/providers/index.ts"

const json = (value: unknown) => JSON.stringify(value)
const types = (signals: ReadonlyArray<AgentSignal>) =>
  signals.map((s) => (s.type === "fault" ? `fault:${s.reason}` : s.type === "ended" ? `ended:${s.outcome}` : s.type))

const result = (answers: ReadonlyArray<string>, subtype = "success") => json({ event: "result", subtype, answers })

describe("E3: sim-a matches turns by the id C3Code sent", () => {
  it("accepts the current turn, and ignores repeated messages about earlier ones", () => {
    const a = makeAdapter("sim-a")
    a.turn("t1", [])
    expect(types(a.decode(json({ event: "replay", uuid: "t1" })))).toEqual(["started"])
    expect(types(a.decode(result(["t1"])))).toEqual(["ended:completed"])
    a.turn("t2", [])
    // An old result must not end the new turn, whatever outcome it has.
    expect(a.decode(result(["t1"], "error"))).toEqual([])
    expect(a.decode(json({ event: "replay", uuid: "t1" }))).toEqual([])
    expect(types(a.decode(result(["t2"], "interrupted")))).toEqual(["ended:interrupted"])
  })

  it.each([[[]], [["other"]], [["t1", "other"]]])("E2: treats a result for %j as unexpected", (answers) => {
    const a = makeAdapter("sim-a")
    a.turn("t1", [])
    expect(types(a.decode(result(answers)))).toEqual(["fault:unexpected-turn"])
  })
})

const event = (method: string, id: string, status: string) =>
  json({ method: `turn/${method}`, params: { turn: { id, status } } })
const reply = (id: string, turn: string) => json({ id, result: { turn: { id: turn } } })

describe("E3: sim-b matches turns by the provider's own id", () => {
  it("waits for the reply when the start and end arrive first", () => {
    const b = makeAdapter("sim-b")
    b.turn("t1", [])
    expect(b.decode(event("started", "p1", "inProgress"))).toEqual([])
    expect(b.decode(event("completed", "p1", "failed"))).toEqual([])
    const signals = b.decode(reply("t1", "p1"))
    expect(types(signals)).toEqual(["started", "started", "ended:failed"])
    expect(signals.at(-1)).toMatchObject({ turnId: "t1", providerTurnId: "p1" })
  })

  it("ignores repeated messages about an earlier turn", () => {
    const b = makeAdapter("sim-b")
    b.turn("t1", [])
    b.decode(reply("t1", "p1"))
    b.decode(event("completed", "p1", "completed"))
    b.turn("t2", [])
    expect(b.decode(event("completed", "p1", "failed"))).toEqual([])
    expect(b.decode(reply("t1", "p1"))).toEqual([])
    expect(types(b.decode(reply("t2", "p2")))).toEqual(["started"])
    expect(types(b.decode(event("completed", "p2", "completed")))).toEqual(["ended:completed"])
  })

  it("E2: treats any other turn as unexpected, including one that arrives before the reply", () => {
    const idle = makeAdapter("sim-b")
    expect(types(idle.decode(event("started", "p9", "inProgress")))).toEqual(["fault:unexpected-turn"])

    const early = makeAdapter("sim-b")
    early.turn("t1", [])
    early.decode(event("started", "p9", "inProgress"))
    expect(types(early.decode(reply("t1", "p1")))).toEqual(["started", "fault:unexpected-turn"])

    const reused = makeAdapter("sim-b")
    reused.turn("t1", [])
    reused.decode(reply("t1", "p1"))
    reused.decode(event("completed", "p1", "completed"))
    reused.turn("t2", [])
    expect(types(reused.decode(reply("t2", "p1")))).toEqual(["fault:unexpected-turn"])
  })

  it("E1: treats a refused turn as failed, with no provider id", () => {
    const b = makeAdapter("sim-b")
    b.turn("t1", [])
    expect(b.decode(json({ id: "t1", error: { message: "no" } }))).toEqual([
      { type: "ended", turnId: "t1", providerTurnId: null, outcome: "failed" },
    ])
  })
})

describe("E6: anything unrecognized is a fault, and never includes the agent's text", () => {
  it.each([
    ["not JSON", "secret-text"],
    ["a list", "[]"],
    ["an empty object", "{}"],
    ["sim-a: an unknown event", json({ event: "secret-text" })],
    ["sim-a: an unknown result", json({ event: "result", subtype: "secret-text", answers: ["t1"] })],
    ["sim-a: a built-in property as a result", json({ event: "result", subtype: "constructor", answers: ["t1"] })],
    ["sim-a: an incomplete ready message", json({ event: "ready", sessionId: "s", mcp: "connected" })],
    ["sim-a: an unknown MCP status", json({ event: "ready", sessionId: "s", mcp: "secret-text", tools: [] })],
    ["sim-b: an unknown method", json({ method: "secret-text" })],
    [
      "sim-b: an unknown status",
      json({ method: "turn/completed", params: { turn: { id: "p", status: "secret-text" } } }),
    ],
    [
      "sim-b: a start that has already ended",
      json({ method: "turn/started", params: { turn: { id: "p", status: "completed" } } }),
    ],
    ["sim-b: a reply without a turn", json({ id: "t1", result: {} })],
    ["sim-b: an approval without an id", json({ method: "item/requestApproval" })],
  ])("%s", (name, text) => {
    for (const provider of ["sim-a", "sim-b"] as const) {
      if (name.startsWith("sim-") && !name.startsWith(provider)) continue
      const adapter = makeAdapter(provider)
      adapter.turn("t1", [])
      expect([provider, adapter.decode(text)]).toEqual([provider, [{ type: "fault", reason: "unknown-message" }]])
    }
  })

  it("ignores only the listed harmless messages, and always denies approvals", () => {
    expect(makeAdapter("sim-a").decode(json({ event: "text", text: "hi" }))).toEqual([])
    expect(makeAdapter("sim-b").decode(json({ method: "item/text/delta" }))).toEqual([])
    const [a] = makeAdapter("sim-a").decode(json({ event: "can-use-tool", id: "1" }))
    const [b] = makeAdapter("sim-b").decode(json({ method: "item/requestApproval", id: "1" }))
    expect(a?.type === "approval" && JSON.parse(a.reply)).toEqual({ type: "permission", id: "1", behavior: "deny" })
    expect(b?.type === "approval" && JSON.parse(b.reply)).toEqual({ id: "1", result: { decision: "decline" } })
  })
})
