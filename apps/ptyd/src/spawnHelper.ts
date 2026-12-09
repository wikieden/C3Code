/**
 * node-pty 1.1.0 ships its macOS `spawn-helper` without the execute bit, so every terminal
 * fails with "posix_spawnp failed". ptyd sets the bit on node-pty's own copy before the first
 * terminal. node-pty's install scripts are never run (pnpm-workspace.yaml), so this is the
 * only place that does it.
 */
import { chmodSync, existsSync, statSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"

/** The helper's path if it had to be made executable, otherwise null. */
export const ensureSpawnHelper = (): string | null => {
  if (process.platform === "win32") return null
  const root = dirname(createRequire(import.meta.url).resolve("node-pty/package.json"))
  for (const dir of ["build/Release", "build/Debug", `prebuilds/${process.platform}-${process.arch}`]) {
    const helper = join(root, dir, "spawn-helper")
    if (!existsSync(helper)) continue
    const mode = statSync(helper).mode
    if ((mode & 0o100) !== 0) return null
    chmodSync(helper, mode | 0o111)
    return helper
  }
  return null
}
