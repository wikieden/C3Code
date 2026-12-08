/**
 * M8 decision B ①: the real C3Code server and built interface with fake agents acting out the
 * M8 scenario (test/fixtures/fake-role.ts "fake-m8"), for a click-through in a browser. No
 * model runs. Usage, after `pnpm build`:
 *
 *   node apps/server/real/m8-ui.ts <port> [claude-codex|codex-claude|claude-dsh-codex]
 *
 * The run folder is work/m8-e2e/runs/ui-<time>/; the launch credential is in its data/ folder
 * (open the interface with `pnpm c3code open <run folder>/config.json`).
 */
import { spawn } from "node:child_process"
import { mkdirSync } from "node:fs"
import { join, resolve } from "node:path"
import { fakeDsh } from "../test/fakeDsh.ts"
import { realBridges } from "../test/realBridges.ts"
import { makeRepo } from "./m8.ts"

const port = Number(process.argv[2])
if (!Number.isInteger(port) || port < 1024) throw new Error("usage: m8-ui.ts <port>")
const runDir = resolve(
  import.meta.dirname,
  "../../../work/m8-e2e/runs",
  `ui-${new Date().toISOString().replace(/[:.]/g, "-")}`,
)
mkdirSync(runDir, { recursive: true, mode: 0o700 })
const repo = makeRepo(join(runDir, "repo"))
const bridges = realBridges(join(runDir, "fakes"))
const config = {
  port,
  dataDir: join(runDir, "data"),
  providers: {
    claude: bridges.claude("fake-m8"),
    codex: bridges.codex("fake-m8"),
    dsh: fakeDsh(join(runDir, "fakes", "dsh-install"), { mode: "m8", log: join(runDir, "acp.jsonl") }),
  },
  workRoot: join(runDir, "agents"),
  readyTimeoutMs: 30_000,
  access: "worker-tools",
  repo,
}
const configPath = join(runDir, "config.json")
const { writeFileSync } = await import("node:fs")
writeFileSync(configPath, JSON.stringify(config, null, 2), { mode: 0o600 })
console.log(`M8 click-through: ${runDir}\nOpen it with: pnpm c3code open ${configPath}`)
const server = spawn(process.execPath, [join(import.meta.dirname, "../src/main.ts"), configPath], {
  env: { PATH: process.env.PATH ?? "" },
  stdio: "inherit",
})
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => server.kill("SIGTERM"))
server.on("exit", (code) => process.exit(code ?? 0))
