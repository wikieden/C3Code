import * as Exit from "effect/Exit"
import * as Schema from "effect/Schema"
import { describe, expect, it } from "vitest"
import { AddNote, EventEnvelope, StrictParse } from "./index.ts"

const valid = { commandId: "c1", text: "hello", origin: { source: "web", client: "test" } }
const strict = Schema.decodeUnknownExit(AddNote, StrictParse)

describe("decoding rule 1: commands are strict", () => {
  it("accepts a valid command", () => {
    expect(Exit.isSuccess(strict(valid))).toBe(true)
  })
  it("rejects an unknown top-level field", () => {
    expect(Exit.isFailure(strict({ ...valid, deniedPaths: ["/etc"] }))).toBe(true)
  })
  it("rejects an unknown nested field", () => {
    expect(Exit.isFailure(strict({ ...valid, origin: { ...valid.origin, sandbox: "off" } }))).toBe(true)
  })
  it("default decoding silently drops unknown fields, which is why rule 1 exists", () => {
    const out = Schema.decodeUnknownSync(AddNote)({ ...valid, deniedPaths: ["/etc"] })
    expect(out).toEqual(valid)
  })
})

describe("decoding rule 3: stored events keep unknown fields", () => {
  const raw = {
    type: "note.added",
    version: 2,
    data: { id: "n1", text: "a", source: "web", future: { nested: [1, 2] } },
  }
  it("keeps unknown fields at both levels and round-trips", () => {
    const decoded = Schema.decodeUnknownSync(EventEnvelope)(raw)
    expect(decoded).toEqual(raw)
    expect(Schema.encodeSync(EventEnvelope)(decoded)).toEqual(raw)
  })
})

describe("decoding rule 6: JSON Schema export", () => {
  it("exports the command schema", () => {
    const doc = Schema.toJsonSchemaDocument(AddNote)
    const text = JSON.stringify(doc)
    expect(text).toContain("commandId")
    expect(text).toContain("origin")
  })
})
