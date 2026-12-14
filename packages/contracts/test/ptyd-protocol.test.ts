/**
 * O1: the ptyd protocol never changes without a new version (ARCHITECTURE-PLAN 2.1 item 5,
 * after Orca's daemon-protocol-bump test). RELEASED holds the fingerprint of every version
 * ever used; a released fingerprint is never edited. To change the protocol: raise
 * PTYD_PROTOCOL_VERSION, add its fingerprint here, and decide whether the old version
 * stays in PTYD_PREVIOUS_VERSIONS.
 */
import { createHash } from "node:crypto"
import * as Schema from "effect/Schema"
import { describe, expect, it } from "vitest"
import {
  PTYD_PREVIOUS_VERSIONS,
  PTYD_PROTOCOL_VERSION,
  PtydMessage,
  PtydRequest,
  ptydProtocolSchema,
  StrictParse,
} from "../src/index.ts"

const RELEASED: Readonly<Record<number, string>> = {
  1: "8dec41917bee8d66f30ae0a13b1ca44ac9d46ebabddbc4b41f1f5b7762a7b648",
  // O3: terminals carry the modes their program set.
  2: "b7fcd9427192b1e2d87ba08bb53be935efa4283c1248f93c8fddf7df53fd59b5",
}

const fingerprint = (version = PTYD_PROTOCOL_VERSION) =>
  createHash("sha256")
    .update(JSON.stringify(ptydProtocolSchema(version)))
    .digest("hex")

describe("the ptyd protocol version", () => {
  it("matches the fingerprint recorded for it: a change needs a new version", () => {
    expect(RELEASED[PTYD_PROTOCOL_VERSION], `record version ${PTYD_PROTOCOL_VERSION}: ${fingerprint()}`).toBeDefined()
    expect(fingerprint(), "the protocol changed: raise PTYD_PROTOCOL_VERSION").toBe(RELEASED[PTYD_PROTOCOL_VERSION])
  })

  it("still speaks every earlier version exactly as it was released", () => {
    for (const v of PTYD_PREVIOUS_VERSIONS) expect(fingerprint(v), `version ${v} changed`).toBe(RELEASED[v])
  })

  it("only lists earlier released versions as still spoken", () => {
    for (const v of PTYD_PREVIOUS_VERSIONS) {
      expect(v).toBeLessThan(PTYD_PROTOCOL_VERSION)
      expect(RELEASED[v]).toBeDefined()
    }
    expect(
      Object.keys(RELEASED)
        .map(Number)
        .toSorted((a, b) => a - b)
        .at(-1),
    ).toBe(PTYD_PROTOCOL_VERSION)
  })
})

describe("ptyd messages decode strictly", () => {
  const request = Schema.decodeUnknownSync(PtydRequest)
  const message = Schema.decodeUnknownSync(PtydMessage)

  it("accepts the shapes and refuses unknown fields and bad names", () => {
    expect(request({ _tag: "Write", id: 1, terminalId: "launch-1", data: "ls\r" }, StrictParse)._tag).toBe("Write")
    expect(() => request({ _tag: "Write", id: 1, terminalId: "launch-1", data: "", extra: 1 }, StrictParse)).toThrow()
    expect(() => request({ _tag: "List", id: 1, terminalId: "../x" }, StrictParse)).toThrow()
    expect(() => request({ _tag: "Attach", id: 1, terminalId: "../x", from: null }, StrictParse)).toThrow()
    expect(() => request({ _tag: "Resize", id: 1, terminalId: "t", cols: 0, rows: 24 }, StrictParse)).toThrow()
    expect(message({ _tag: "Output", terminalId: "t", offset: 0, data: "hi" }, StrictParse)._tag).toBe("Output")
  })
})
