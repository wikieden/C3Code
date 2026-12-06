/**
 * Runs M4's R0 for an ACP agent (r0/acp.ts), in the user's own terminal:
 *
 *   node r0/main.ts --stage r0 --provider dsh|agy [--check-only] [--ignore-temp <path>]...
 *     [--agy-flag --process-per-session | --agy-flag --include-default-customizations=false]
 *
 * No prompt is sent and no key is passed: dsh gets none (the user's decision 3, M4 plan 7),
 * and Antigravity uses the login it keeps itself, which C3Code never opens.
 *
 * dsh is found on the login shell's PATH; its real path (bin.js) is run with the Node in
 * the same folder (ACP-FINDINGS 2.1), with C3Code's patch, its own DSH_HOME, HOME and
 * TMPDIR under the run's temporary folder, telemetry off and `read-only` mode.
 * Antigravity runs as `agy acp --disable-telemetry --sandbox --log-file <run folder>`.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { captureShellEnv } from "../src/shellEnv.ts"
import { type AcpProvider, runAcpR0 } from "./acp.ts"
import { AGY_OWN, findAcpAgent, NEVER_OPEN } from "./acpAgents.ts"
import { NODE } from "./clis.ts"
import { recordEnd } from "./shared.ts"

const resultsDir = resolve(import.meta.dirname, "../../results/r0-runs")

const argv = process.argv.slice(2)
const option = (name: string) => {
  const at = argv.indexOf(`--${name}`)
  return at === -1 ? undefined : argv[at + 1]
}
const many = (name: string) =>
  argv.flatMap((arg, i) => (arg === `--${name}` && argv[i + 1] !== undefined ? [argv[i + 1]!] : []))
const checkOnly = argv.includes("--check-only")
const provider = option("provider") as AcpProvider
const agyFlags = many("agy-flag")
const runName = `r0-${provider}${agyFlags.length > 0 ? "-variant" : ""}`

let workDir: string | null = null
const fail = (message: string): never => {
  if (workDir !== null) rmSync(workDir, { recursive: true, force: true })
  process.stderr.write(`R0 did not start: ${message}\n`)
  const saved = checkOnly ? null : recordEnd(runName, "did-not-start", message)
  if (saved !== null) process.stderr.write(`Saved: ${saved}\n`)
  process.exit(2)
}

if (provider !== "dsh" && provider !== "agy") fail("use --provider dsh or --provider agy")
if (process.platform !== "darwin") fail("R0 checks processes on macOS only")
if (process.version !== NODE) fail(`run it with Node ${NODE}, not ${process.version}`)
const ignore = many("ignore-temp").map((p) => resolve(p))

const shellEnv = await captureShellEnv()
workDir = checkOnly ? null : mkdtempSync(join(tmpdir(), "c3-r0-acp-"))
const found = findAcpAgent(provider, shellEnv.env.PATH ?? "", workDir, { agyFlags })
if ("problem" in found) fail(found.problem)
const setup = found as Exclude<typeof found, { readonly problem: string }>
const { agent, agentPrograms, versionLine } = setup
const expected = { agentInfo: setup.agentInfo }
// R0 passes no key (decision 3).
const providerEnv = setup.providerEnv

const userFolders = [join(homedir(), ".dsh"), join(homedir(), ".gemini")]
const sharedFolders = [...new Set(["/tmp", process.env.TMPDIR ?? tmpdir()].map((f) => realpathSync(f)))]

if (checkOnly) {
  process.stdout.write(
    [
      `Check only (R0, ${provider}): no agent or model was started.`,
      `  Node: ${process.version} (ok)`,
      `  Agent: ${versionLine} (ok)`,
      `  Command: ${agent.join(" ")}`,
      `  Variables set for it (names only): ${Object.keys(providerEnv).join(", ")}`,
      `  Shell environment: ${shellEnv.source}, ${Object.keys(shellEnv.env).length} variables`,
      `  Folders compared by name, size and time: ${[...userFolders, ...sharedFolders].join(", ")}`,
      `  Left out of the comparison: ${ignore.join(", ") || "nothing"}`,
      "  Starts without asking: nothing to type.",
      "",
    ].join("\n"),
  )
  process.exit(0)
}

process.stdout.write(
  [
    `R0 connection check (M4): ${versionLine}, Node ${process.version}.`,
    `It starts ${provider} through C3Code's ACP bridge, opens one session with C3Code's MCP server,`,
    "checks the agent's answers, processes, credentials and folders, then stops it.",
    "It sends no prompt and passes no key, so the model is not used.",
    `Before and after, it compares ${[...userFolders, ...sharedFolders].join(", ")} by name, size and time.`,
    "Files the run added or changed in your agent folders are searched for C3Code's credentials;",
    "a file whose name suggests a login is never opened.",
    "Temporary files are searched for secrets and then deleted.",
    "",
  ].join("\n"),
)

let code = 1
try {
  const result = await runAcpR0({
    provider,
    agent,
    agentPrograms,
    helperPrograms: setup.helperPrograms ?? [],
    makeDirs: setup.makeDirs,
    agentInfo: expected.agentInfo,
    workDir: workDir!,
    providerEnv,
    userFolders,
    agentOwn: provider === "agy" ? AGY_OWN : [],
    neverOpen: NEVER_OPEN,
    sharedFolders,
    ignore,
    shellEnv,
  })
  mkdirSync(resultsDir, { recursive: true, mode: 0o700 })
  const reportPath = join(resultsDir, `${runName}-${new Date().toISOString().replace(/[:.]/g, "-")}.json`)
  writeFileSync(reportPath, result.text, { mode: 0o600 })
  for (const c of result.checks) process.stdout.write(`${c.ok ? "PASS" : "FAIL"}  ${c.id}: ${c.detail}\n`)
  process.stdout.write(`\nR0 ${result.passed ? "passed" : "did not pass"}. Report: ${reportPath}\n`)
  code = result.passed ? 0 : 1
} catch (error) {
  const message = error instanceof Error ? error.message : String(error)
  process.stderr.write(`R0 stopped with an error: ${message}\n`)
  const saved = recordEnd(runName, "error", message)
  if (saved !== null) process.stderr.write(`Saved: ${saved}\n`)
} finally {
  if (workDir !== null) rmSync(workDir, { recursive: true, force: true })
}
process.exit(code)
