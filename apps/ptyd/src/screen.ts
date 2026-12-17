/**
 * O3: each terminal's output also goes through a terminal emulator without a window
 * (@xterm/headless, the same xterm.js the interface shows). It does two things:
 *
 *   - It answers the program's questions to its terminal (where the cursor is, what kind of
 *     terminal this is, whether a mode is set), even when no window shows the terminal:
 *     agents start with none open. Windows never answer (apps/web, src/terminal), so a
 *     terminal shown in two windows gets one answer, not two. Colour questions get no
 *     answer: each window has its own colours, and a program falls back to its own. O4: it
 *     also answers a program that asks whether its status reports (OSC 7501) are read.
 *   - It remembers the modes the program set (TerminalModes), so a screen that missed the
 *     start of the output can set them again (restoreModes).
 *
 * It keeps no scrollback: only the visible screen, which the answers about the cursor need.
 * Only live output is written to it, once, so an answer is never sent twice.
 */
import { createRequire } from "node:module"
import type { Terminal as HeadlessTerminal } from "@xterm/headless"
import { TRACKED_PRIVATE_MODES, type TerminalModes } from "@c3code/contracts"

// @xterm/headless is CommonJS only.
const { Terminal } = createRequire(import.meta.url)("@xterm/headless") as typeof import("@xterm/headless")

/** The states and kinds of status report C3Code knows. */
export const STATUS_REPORTS = "\x1b]7501;?:states=idle,working,done,blocked,error:kinds=permission,question,auth\x1b\\"

const TRACKED = new Set(TRACKED_PRIVATE_MODES)

export class Screen {
  private readonly terminal: HeadlessTerminal
  private readonly modes = new Map<number, boolean>()
  private keypad = false
  private answering = true

  constructor(cols: number, rows: number, answer: (reply: string) => void) {
    this.terminal = new Terminal({ cols, rows, scrollback: 0, allowProposedApi: true, logLevel: "off" })
    this.terminal.onData((reply) => {
      if (this.answering) answer(reply)
    })
    const parser = this.terminal.parser
    // Each handler only notes the mode and returns false, so the emulator still acts on it.
    const note = (on: boolean) => (params: ReadonlyArray<number | ReadonlyArray<number>>) => {
      for (const p of params) if (typeof p === "number" && TRACKED.has(p)) this.modes.set(p, on)
      return false
    }
    parser.registerCsiHandler({ prefix: "?", final: "h" }, note(true))
    parser.registerCsiHandler({ prefix: "?", final: "l" }, note(false))
    parser.registerEscHandler({ final: "=" }, () => ((this.keypad = true), false))
    parser.registerEscHandler({ final: ">" }, () => ((this.keypad = false), false))
    // O4: whether status reports (OSC 7501) are read here. Claude Code sends none without this
    // answer. The reports themselves are read by the server (apps/server, app/programStatus.ts).
    parser.registerOscHandler(7501, (data) => {
      if (data === "?" && this.answering) answer(STATUS_REPORTS)
      return true
    })
    // A full reset (RIS) or a soft one (DECSTR) puts every mode back to its default.
    const reset = () => {
      this.modes.clear()
      this.keypad = false
      return false
    }
    parser.registerEscHandler({ final: "c" }, reset)
    parser.registerCsiHandler({ intermediates: "!", final: "p" }, reset)
  }

  write(data: string): void {
    this.terminal.write(data)
  }

  resize(cols: number, rows: number): void {
    this.terminal.resize(cols, rows)
  }

  /** After the program exits, nothing is answered any more. */
  stopAnswering(): void {
    this.answering = false
  }

  current(): TerminalModes {
    return {
      privateModes: Object.fromEntries([...this.modes].map(([mode, on]) => [String(mode), on])),
      keypad: this.keypad,
    }
  }

  dispose(): void {
    this.answering = false
    this.terminal.dispose()
  }
}
