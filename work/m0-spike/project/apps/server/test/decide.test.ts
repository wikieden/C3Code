import { describe, expect, it } from "vitest"
import { decideAddNote } from "../src/decide.ts"

const command = { commandId: "c1", text: "hi", origin: { source: "web", client: "t" } } as const
const ctx = { now: "2026-12-01T00:00:00.000Z", maxNotes: 2 }

describe("decideAddNote (pure)", () => {
  it("accepts and assigns the next sequence number", () => {
    const d = decideAddNote({ lastSeq: 4, noteCount: 1 }, command, ctx)
    expect(d).toMatchObject({ _tag: "Accepted", seq: 5, event: { data: { id: "n5", text: "hi", source: "web" } } })
  })
  it("rejects at the limit", () => {
    expect(decideAddNote({ lastSeq: 2, noteCount: 2 }, command, ctx)._tag).toBe("Rejected")
  })
  it("is deterministic", () => {
    const s = { lastSeq: 0, noteCount: 0 }
    expect(decideAddNote(s, command, ctx)).toEqual(decideAddNote(s, command, ctx))
  })
})
