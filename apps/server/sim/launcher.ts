/** Starts the simulated agent as a child, like a CLI whose launcher starts the real program. */
import { spawn } from "node:child_process"
import { join } from "node:path"

const child = spawn(process.execPath, [join(import.meta.dirname, "agent.ts"), ...process.argv.slice(2)], {
  stdio: "inherit",
})
child.once("exit", (code) => process.exit(code ?? 1))
