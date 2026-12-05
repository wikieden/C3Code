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
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { captureShellEnv } from "../src/shellEnv.ts"
import { type AcpProvider, runAcpR0 } from "./acp.ts"
import { NODE } from "./clis.ts"
import { recordEnd } from "./shared.ts"

const resultsDir = resolve(import.meta.dirname, "../../results/r0-runs")
const PATCH = resolve(import.meta.dirname, "../../results/dsh-c3code.patch.yml")
/** The versions checked in M2 (ACP-FINDINGS). Another version stops the run. */
export const ACP_AGENTS = {
  dsh: { package: "0.2.2-rc.5", agentInfo: { name: "deepseek-harness-acp", version: "0.0.1" } },
  agy: { package: "1.5.24", agentInfo: { name: "Antigravity ACP Server", version: "1.5.24" } },
} as const
/** Extra `agy acp` flags R0 may try (M4 plan section 2). */
const AGY_FLAGS = new Set(["--process-per-session", "--include-default-customizations=false"])
/**
 * Antigravity's own logs, sessions and state in ~/.gemini: changes there are listed, not
 * failed (M4 plan 4.1). Its settings (antigravity-cli/settings.json), config/, skills and
 * everything else must not change.
 */
export const AGY_OWN = [
  "jetski-standalone-oauth-token",
  ...[
    "annotations",
    "brain",
    "cache",
    "cli.log",
    "conversation_summaries.db",
    "conversations",
    "crashes",
    "daemon",
    "history.jsonl",
    "implicit",
    "jetbox_summaries_proto.pb",
    "jetski_state.pbtxt",
    "last_check.timestamp",
    "log",
    "persistent_terminals",
    "presence",
    "updater",
  ].map((name) => `antigravity-cli/${name}`),
]

/** Login files in the user's folders (~/.dsh, ~/.gemini), never opened. */
export const NEVER_OPEN = [".credentials.yaml", "jetski-standalone-oauth-token"]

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
for (const flag of agyFlags) if (provider !== "agy" || !AGY_FLAGS.has(flag)) fail(`--agy-flag ${flag} is not allowed`)
const ignore = many("ignore-temp").map((p) => resolve(p))

const shellEnv = await captureShellEnv()
/** A program on the login shell's PATH, as the user's terminal would find it. */
const onPath = (name: string) => {
  for (const dir of (shellEnv.env.PATH ?? "").split(":")) {
    const path = join(dir, name)
    if (dir !== "" && existsSync(path)) return path
  }
  return fail(`${name} is not on your login shell's PATH`)
}
const run = (program: string, args: ReadonlyArray<string>) => {
  try {
    return execFileSync(program, [...args], {
      encoding: "utf8",
      timeout: 20_000,
      env: { PATH: "/usr/bin:/bin" },
    }).trim()
  } catch {
    return fail(`could not run ${program} ${args.join(" ")}`)
  }
}

const expected = ACP_AGENTS[provider]
let agent: ReadonlyArray<string>
let agentPrograms: ReadonlyArray<string>
let versionLine: string
workDir = checkOnly ? null : mkdtempSync(join(tmpdir(), "c3-r0-acp-"))
const providerEnv: Record<string, string | null> = {}
if (provider === "dsh") {
  const link = onPath("dsh")
  const binJs = realpathSync(link)
  const node = join(dirname(link), "node")
  if (!existsSync(node)) fail(`no node next to ${link}`)
  const pkg = JSON.parse(readFileSync(resolve(binJs, "../../package.json"), "utf8")) as { version?: string }
  if (pkg.version !== expected.package) fail(`expected dsh ${expected.package}, found ${String(pkg.version)}`)
  if (!existsSync(PATCH)) fail(`C3Code's dsh patch is missing: ${PATCH}`)
  const nodeVersion = run(node, ["--version"])
  agent = [node, binJs, "--profile", "acp", "--patch", PATCH]
  agentPrograms = [realpathSync(node)]
  versionLine = `dsh ${pkg.version} (${binJs}), Node ${nodeVersion} (${realpathSync(node)})`
  if (workDir !== null) {
    const home = join(workDir, "dsh")
    for (const sub of ["dsh-home", "home", "tmp"]) mkdirSync(join(home, sub), { recursive: true, mode: 0o700 })
    providerEnv.DSH_HOME = join(home, "dsh-home")
    providerEnv.HOME = join(home, "home")
    providerEnv.TMPDIR = join(home, "tmp")
  } else for (const name of ["DSH_HOME", "HOME", "TMPDIR"]) providerEnv[name] = "<run folder>"
  providerEnv.DSH_TELEMETRY_MODE = "DISABLED"
  providerEnv.DSH_PERMISSION_MODE = "read-only"
  // R0 passes no key (decision 3); one from the user's shell is removed.
  providerEnv.DEEPSEEK_API_KEY = null
} else {
  const link = onPath("agy")
  const program = realpathSync(link)
  const version = run(program, ["--version"])
  if (version !== expected.package) fail(`expected agy ${expected.package}, found "${version}"`)
  const logDir = workDir === null ? "<run folder>" : join(workDir, "agy")
  if (workDir !== null) {
    mkdirSync(join(logDir, "tmp"), { recursive: true, mode: 0o700 })
    providerEnv.TMPDIR = join(logDir, "tmp")
  } else providerEnv.TMPDIR = "<run folder>"
  agent = [
    program,
    "acp",
    "--disable-telemetry",
    "--sandbox",
    "--log-file",
    join(logDir, "acp-{launch}.log"),
    ...agyFlags,
  ]
  agentPrograms = [program]
  versionLine = `agy ${version} (${program})`
}

const userFolders = [join(homedir(), ".dsh"), join(homedir(), ".gemini")]
const sharedFolders = [...new Set(["/tmp", process.env.TMPDIR ?? tmpdir()].map((f) => realpathSync(f)))]

if (checkOnly) {
  process.stdout.write(
    [
      `Check only (R0, ${provider}): no agent or model was started.`,
      `  Node: ${process.version} (ok)`,
      `  Agent: ${versionLine} (ok)`,
      `  Command: ${agent!.join(" ")}`,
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
    agent: agent!,
    agentPrograms: agentPrograms!,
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
