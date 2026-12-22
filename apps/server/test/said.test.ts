/** v0.1.2: what a chat agent says reaches the conversation: its words only, whole, and without secrets. */
import { expect, it } from "vitest"
import { SAID_MAX } from "@c3code/contracts"
import { saidText } from "../src/app/approvals/answer.ts"
import { acp } from "../src/runtime/chat/acpAdapter.ts"
import { claude, codex } from "../src/runtime/chat/realAdapters.ts"

const line = (value: unknown) => JSON.stringify(value)

it("Claude: text, without thinking or tool calls; nothing from an earlier turn", () => {
  const a = claude({ access: "worker-tools" })
  a.turn("t1", [])
  const says = (content: ReadonlyArray<unknown>, stamp = "t1") =>
    a.decode(
      line({
        kind: "sdk",
        message: { type: "assistant", message: { content }, parent_tool_use_id: null, user_message_uuid: stamp },
      }),
    )
  expect(says([{ type: "thinking", thinking: "hidden" }])).toEqual([
    { type: "started", turnId: "t1", providerTurnId: "t1" },
  ])
  expect(
    says([
      { type: "text", text: "I read it.\n" },
      { type: "tool_use", id: "r", name: "Read", input: {} },
    ]),
  ).toEqual([{ type: "said", text: "I read it." }])
  expect(says([{ type: "text", text: " \n" }])).toEqual([])
  a.decode(line({ kind: "sdk", message: { type: "result", subtype: "success", user_message_uuid: "t1" } }))
  a.turn("t2", [])
  expect(says([{ type: "text", text: "late" }])).toEqual([])
})

it("Codex: a finished message once, and no reasoning", () => {
  const a = codex({ access: "worker-tools" })
  a.turn("t1", [])
  a.decode(line({ kind: "rpc", message: { id: "t1", result: { turn: { id: "c1" } } } }))
  const item = (method: string, entry: unknown) =>
    a.decode(line({ kind: "rpc", message: { method, params: { turnId: "c1", item: entry } } }))
  expect(item("item/started", { type: "agentMessage", id: "a", text: "" })).toEqual([])
  expect(item("item/completed", { type: "agentMessage", id: "a", text: "Done." })).toEqual([
    { type: "said", text: "Done." },
  ])
  expect(item("item/completed", { type: "reasoning", id: "r", text: "hidden" })).toEqual([])
})

it("ACP: only in a turn", () => {
  const a = acp({ access: "worker-tools" })
  expect(a.decode(line({ kind: "said", text: "early" }))).toEqual([{ type: "fault", reason: "unexpected-turn" }])
  a.turn("t1", [])
  expect(a.decode(line({ kind: "said", text: "Hello." }))).toEqual([{ type: "said", text: "Hello." }])
})

it("is saved without secrets, and cut with a note when it is too long", () => {
  const secret = "launch-credential-123"
  expect(saidText(`it is ${secret}`, [secret])).toBe("it is [REDACTED]")
  // The secret lies across the place of the cut.
  const long = saidText(`${"x".repeat(SAID_MAX - 30)}${secret}${"y".repeat(100)}`, [secret])
  expect(long.length).toBeLessThanOrEqual(SAID_MAX)
  expect(long).not.toContain("launch-")
  expect(long).toMatch(/\[C3Code cut the rest\.\]$/)
})
