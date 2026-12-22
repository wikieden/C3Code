/**
 * What v0.1 was tested with (release-plan 4.5, M8 decisions D and F; Claude Code as in the real
 * chat run of 2026-12-22). A Claude Code or Codex version other than these only warns (decision D); dsh has its own
 * rule (src/dsh.ts).
 */
import { join } from "node:path"

export const TESTED_CLIS = {
  claude: "2.1.354 (Claude Code)",
  codex: "codex-cli 0.174.0",
} as const

/** Where each installer puts the CLI, under the user's home. Otherwise it is looked for on PATH. */
export const CLI_PLACES = (home: string) => ({
  claude: join(home, ".local/bin/claude"),
  codex: join(home, ".codex/packages/standalone/current/bin/codex"),
})

/** Decision F: the lowest supported Node, and the one the project develops on. */
export const MIN_NODE = "v24.22.3"
export const DEV_NODE = "v26.13.1"

const parts = (v: string) => v.replace(/^v/, "").split(".").map(Number)

const numbers = (text: string) => (/\d+(?:\.\d+)+/.exec(text)?.[0] ?? "0").split(".").map(Number)

/** True when what a CLI's `--version` printed is at least `min`. */
export const atLeast = (version: string, min: string): boolean => {
  const [a, b] = [numbers(version), numbers(min)]
  for (let i = 0; i < b.length; i++) if ((a[i] ?? 0) !== b[i]) return (a[i] ?? 0) > b[i]!
  return true
}

/** True when `version` (v24.22.3 style) is at least MIN_NODE. */
export const nodeSupported = (version: string) => {
  const [a, b] = [parts(version), parts(MIN_NODE)]
  for (let i = 0; i < 3; i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0)
  }
  return true
}
