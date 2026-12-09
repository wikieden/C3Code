/** O1: a terminal's kept output has a fixed size (resource budget). */
import { describe, expect, it } from "vitest"
import { OutputBuffer } from "../src/buffer.ts"

describe("a terminal's output buffer", () => {
  it("keeps everything below its capacity, by offset", () => {
    const b = new OutputBuffer(100)
    b.append("hello ")
    b.append("world")
    expect([b.start, b.end]).toEqual([0, 11])
    expect(b.since(null)).toEqual({ start: 0, data: "hello world", truncated: false })
    expect(b.since(6)).toEqual({ start: 6, data: "world", truncated: false })
    expect(b.since(11)).toEqual({ start: 11, data: "", truncated: false })
  })

  it("drops the oldest output past its capacity, and says so to a client asking for it", () => {
    const b = new OutputBuffer(10)
    for (let i = 0; i < 1000; i++) b.append("0123456789abc")
    expect(b.end).toBe(13_000)
    const kept = b.since(0)
    expect(kept.data.length).toBe(10)
    expect(kept).toMatchObject({ start: 12_990, truncated: true })
    expect(b.since(12_995)).toEqual({ start: 12_995, data: "89abc", truncated: false })
  })

  it("never keeps half of a character made of two code units", () => {
    const b = new OutputBuffer(3)
    b.append("a😀b")
    expect(b.since(null).data).toBe("😀b")
  })
})
