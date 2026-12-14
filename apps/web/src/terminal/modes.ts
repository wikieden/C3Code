/**
 * O3: what the screen writes before output that starts late (past ptyd's kept amount), so it
 * has the modes the program set in the output it missed (ARCHITECTURE-PLAN, O2's open point 2).
 * ptyd remembers them (apps/ptyd/src/screen.ts) and the Opened frame carries them.
 *
 * The modes are those after the kept output. Written first, they are still right at the end:
 * a mode the kept output changes again ends as the output leaves it, which is the same.
 */
import type { TerminalModes } from "@c3code/contracts"

/** The alternate screen comes first: switching to it clears it and moves the cursor. */
const SCREENS = ["47", "1047", "1049"]

const set = (list: ReadonlyArray<readonly [string, boolean]>) =>
  list.map(([mode, on]) => `\x1b[?${mode}${on ? "h" : "l"}`).join("")

export const restoreModes = (modes: TerminalModes | null): string => {
  if (modes === null) return ""
  const entries = Object.entries(modes.privateModes)
  const screen = entries.filter(([mode, on]) => on && SCREENS.includes(mode))
  const rest = entries.filter(([mode]) => !SCREENS.includes(mode))
  return set(screen) + set(rest) + (modes.keypad ? "\x1b=" : "")
}
