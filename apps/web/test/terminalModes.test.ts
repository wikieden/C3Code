/** O3: the sequence a screen writes first, so it has the modes of output it missed. */
import { describe, expect, it } from "vitest"
import { restoreModes } from "../src/terminal/modes.ts"

describe("restoreModes", () => {
  it("switches to the alternate screen first, then sets the rest as last seen", () => {
    expect(restoreModes({ privateModes: { "2004": true, "1049": true, "25": false }, keypad: true })).toBe(
      "\x1b[?1049h\x1b[?25l\x1b[?2004h\x1b=",
    )
  })

  it("leaves a screen that was left alone, and a ptyd that keeps no modes, as they are", () => {
    expect(restoreModes({ privateModes: { "1049": false }, keypad: false })).toBe("")
    expect(restoreModes(null)).toBe("")
  })
})
