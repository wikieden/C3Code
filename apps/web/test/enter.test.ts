import { describe, expect, it } from "vitest"
import { COMPOSITION_GRACE_MS, EnterGuard, type KeyFacts } from "../src/a11y/enter.ts"

const key = (over: Partial<KeyFacts> = {}): KeyFacts => ({
  key: "Enter",
  shiftKey: false,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  isComposing: false,
  keyCode: 13,
  timeStamp: 1_000,
  ...over,
})

describe("Enter in the message box (M7 plan 2.3, criterion 2)", () => {
  it("sends, adds a line with Shift, asks for send-now with ⌘ or Ctrl", () => {
    const guard = new EnterGuard()
    expect(guard.decide(key())).toBe("send")
    expect(guard.decide(key({ shiftKey: true }))).toBe("newline")
    expect(guard.decide(key({ metaKey: true }))).toBe("send-now")
    expect(guard.decide(key({ ctrlKey: true }))).toBe("send-now")
    expect(guard.decide(key({ key: "a" }))).toBe("none")
  })

  it("Chrome's order: keydown while composing, then compositionend — never sends", () => {
    const guard = new EnterGuard()
    guard.compositionStart()
    expect(guard.decide(key({ isComposing: true, keyCode: 229, timeStamp: 100 }))).toBe("none")
    guard.compositionEnd(101)
    // The next, separate Enter sends.
    expect(guard.decide(key({ timeStamp: 900 }))).toBe("send")
  })

  it("Safari's order: compositionend, then keydown with keyCode 229 — never sends", () => {
    const guard = new EnterGuard()
    guard.compositionStart()
    guard.compositionEnd(500)
    expect(guard.decide(key({ keyCode: 229, timeStamp: 501 }))).toBe("none")
  })

  it("Safari variant with keyCode 13 right after compositionend — never sends", () => {
    const guard = new EnterGuard()
    guard.compositionStart()
    guard.compositionEnd(500)
    expect(guard.decide(key({ timeStamp: 500 + COMPOSITION_GRACE_MS - 1 }))).toBe("none")
    expect(guard.decide(key({ timeStamp: 500 + COMPOSITION_GRACE_MS + 50 }))).toBe("send")
  })

  it("isComposing alone, or the composing flag alone, is enough", () => {
    const guard = new EnterGuard()
    expect(guard.decide(key({ isComposing: true }))).toBe("none")
    guard.compositionStart()
    expect(guard.decide(key())).toBe("none")
  })
})
