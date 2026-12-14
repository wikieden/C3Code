/**
 * O3: handing a running CLI its next message, as Orca does: bracketed paste, then Enter 50 ms
 * later (ORCA-ROUTE-PLAN section 1). Only when the program has turned bracketed paste on,
 * which says its input box takes a paste; otherwise the message stays queued. A write to the
 * terminal shows the message was handed over, not that the program read it.
 */
import type { TerminalInfo } from "@c3code/contracts"
import type { TerminalProgram } from "./program.ts"

export const PASTE_START = "\x1b[200~"
export const PASTE_END = "\x1b[201~"
/** The delay between the paste and its Enter. */
export const ENTER_AFTER_MS = 50

/**
 * The text as it may go inside a bracketed paste: no escape or other control character, so
 * it can never end the paste early (`ESC [201~`) or act as a key; line ends as a terminal
 * pastes them (CR), and tabs kept.
 */
export const pasteSafe = (text: string): string =>
  text
    .replace(/\r\n?|\n/g, "\r")
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, "")

/** What is written to the terminal, in order, with the wait before each piece. */
export const pasteSteps = (
  program: TerminalProgram,
  text: string,
): ReadonlyArray<{ readonly afterMs: number; readonly data: string }> => [
  {
    afterMs: 0,
    data: `${program.typedLead === null ? "" : pasteSafe(program.typedLead)}${PASTE_START}${pasteSafe(text)}${PASTE_END}`,
  },
  { afterMs: ENTER_AFTER_MS, data: "\r" },
  ...(program.extraEnterMs === null ? [] : [{ afterMs: program.extraEnterMs, data: "\r" }]),
]

/** The part of a ptyd connection pasting needs. */
export interface PasteTarget {
  readonly list: () => Promise<ReadonlyArray<TerminalInfo>>
  readonly write: (terminalId: string, data: string) => Promise<void>
}

/**
 * Whether the program takes a paste now: it runs and has turned bracketed paste on (ptyd
 * keeps its modes). Waits up to `withinMs` for it.
 */
export const pasteReady = async (to: PasteTarget, launchId: string, withinMs: number): Promise<boolean> => {
  const deadline = Date.now() + withinMs
  for (;;) {
    const info = (await to.list().catch(() => [])).find((t) => t.terminalId === launchId)
    if (info === undefined || info.state !== "running") return false
    if (info.modes?.privateModes["2004"] === true) return true
    if (Date.now() > deadline) return false
    await new Promise((done) => setTimeout(done, 100))
  }
}

/** Types the steps. False when a write failed: the program has exited, or ptyd went away. */
export const typePaste = async (
  to: PasteTarget,
  launchId: string,
  program: TerminalProgram,
  text: string,
): Promise<boolean> => {
  for (const step of pasteSteps(program, text)) {
    if (step.afterMs > 0) await new Promise((done) => setTimeout(done, step.afterMs))
    try {
      await to.write(launchId, step.data)
    } catch {
      return false
    }
  }
  return true
}
