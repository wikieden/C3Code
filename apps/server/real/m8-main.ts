/**
 * Runs one M8 real run (M8-PLAN.md section 3) in the user's own terminal, from the project:
 *
 *   node apps/server/real/m8-main.ts --pairing claude-codex|codex-claude|claude-dsh-codex \
 *     --claude-model <id> --codex-model <id> [--claude-auth subscription|api-key] [--check-only]
 *     [--ignore-new <regex>]
 *
 * The CLIs use the logins the user already has (decision A): Claude's and Codex's own, and for
 * dsh DEEPSEEK_API_KEY from the login shell, given to dsh alone. `--claude-auth api-key` (M8 §6,
 * 2026-12-08) signs Claude in with ANTHROPIC_API_KEY from the login shell instead, given to
 * Claude's bridge alone, as `pnpm c3code init` does by default. Every answer is automatic, by
 * the rules in m8Scenario.ts. `--check-only` checks everything that needs no agent and starts
 * nothing. The run's folder and record go to work/m8-e2e/runs/ (ignored by Git), not /tmp.
 */
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, readdirSync, realpathSync, rmSync, statSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { checkDshProgram, DSH_TESTED_VERSION, findDsh } from "../src/runtime/providers/dsh.ts"
import { captureShellEnv } from "../src/infra/shellEnv.ts"
import { CLI_PLACES, DEV_NODE, MIN_NODE, TESTED_CLIS } from "../src/runtime/providers/tested.ts"
import { runM8, type Program, type Secret } from "./m8.ts"
import { PAIRINGS, type Pairing } from "./m8Scenario.ts"

const AGENTS = resolve(import.meta.dirname, "../agents")
const RUNS = resolve(import.meta.dirname, "../../../work/m8-e2e/runs")
const HOME = homedir()
const CODEX_HOME = join(HOME, ".codex")

/** The CLIs and versions M3–M5 tested (release-plan 4.5). Another version only warns (decision D). */
const CLIS = {
  claude: { path: CLI_PLACES(HOME).claude, tested: TESTED_CLIS.claude },
  codex: { path: CLI_PLACES(HOME).codex, tested: TESTED_CLIS.codex },
} as const
/** Decision F: the lowest supported Node, and the one the project develops on. */
const NODES = [MIN_NODE, DEV_NODE]

const argv = process.argv.slice(2)
const option = (name: string) => {
  const at = argv.indexOf(`--${name}`)
  return at === -1 ? undefined : argv[at + 1]
}
const checkOnly = argv.includes("--check-only")
const fail = (message: string): never => {
  process.stderr.write(`M8 did not start: ${message}\n`)
  process.exit(2)
}

const pairing = option("pairing") as Pairing | undefined
if (pairing === undefined || !(pairing in PAIRINGS)) fail(`use --pairing ${Object.keys(PAIRINGS).join(" | ")}`)
const roles = PAIRINGS[pairing!]
const models = { claude: option("claude-model"), codex: option("codex-model") }
for (const [name, model] of Object.entries(models))
  if (model === undefined || !/^[A-Za-z0-9._:-]{2,80}$/.test(model)) fail(`give the model id with --${name}-model`)
const ignoreNew = option("ignore-new")
const claudeAuth = option("claude-auth") ?? "subscription"
if (claudeAuth !== "subscription" && claudeAuth !== "api-key") fail("--claude-auth must be subscription or api-key")
const claudeKeyed = claudeAuth === "api-key"
if (process.platform !== "darwin") fail("M8 checks processes on macOS only")
if (!NODES.includes(process.version)) fail(`run it with Node ${NODES.join(" or ")}, not ${process.version}`)

const version = (path: string) => {
  try {
    return execFileSync(realpathSync(path), ["--version"], {
      encoding: "utf8",
      timeout: 20_000,
      env: { PATH: "/usr/bin:/bin" },
    }).trim()
  } catch {
    return null
  }
}
const versions = Object.fromEntries(
  (["claude", "codex"] as const).map((p) => {
    const found = version(CLIS[p].path)
    if (found === null) fail(`could not run ${CLIS[p].path} --version`)
    return [p, found!]
  }),
) as Record<"claude" | "codex", string>
const untested = (["claude", "codex"] as const).filter((p) => versions[p] !== CLIS[p].tested)
if (!existsSync(CODEX_HOME)) fail(`${CODEX_HOME} does not exist. Sign in to Codex first.`)

const shellEnv = await captureShellEnv()
/** Values to look for in the run's files: every variable whose name says it is a credential. */
const secrets: ReadonlyArray<Secret> = Object.entries(shellEnv.env)
  .filter(([name, value]) => /(API_?KEY|TOKEN|SECRET|PASSWORD)/i.test(name) && value.length >= 8)
  .map(([name, value]) => ({ name, value }))

const stamp = new Date().toISOString().replace(/[:.]/g, "-")
const runDir = join(RUNS, `${pairing}-${stamp}`)

/** Files under `dir` changed since `since`, at most `depth` folders down. */
const changedSince = (dir: string, since: number, depth = 6, keep: (path: string) => boolean = () => true) => {
  const out: Array<string> = []
  const walk = (at: string, left: number) => {
    let names: Array<string>
    try {
      names = readdirSync(at)
    } catch {
      return
    }
    for (const name of names) {
      const path = join(at, name)
      let stat
      try {
        stat = statSync(path)
      } catch {
        continue
      }
      if (stat.isDirectory()) {
        if (left > 0) walk(path, left - 1)
      } else if (stat.mtimeMs >= since && keep(path)) out.push(path)
    }
  }
  walk(dir, depth)
  return out
}

/**
 * Where the DeepSeek key must never have been (M8-PLAN 3, rule 2): Claude Code's session
 * records and Codex's logs. Paths only; the key goes to grep on stdin and is never shown.
 */
const keySeenIn = (key: string) =>
  [join(HOME, ".claude", "projects"), join(CODEX_HOME, "sessions"), join(CODEX_HOME, "log")]
    .filter((dir) => existsSync(dir))
    .flatMap((dir) => {
      try {
        return execFileSync("/usr/bin/grep", ["-rlF", "-f", "/dev/stdin", dir], {
          input: `${key}\n`,
          encoding: "utf8",
          maxBuffer: 16_000_000,
        })
          .split("\n")
          .filter((line) => line !== "")
      } catch (error) {
        // grep exits with 1 when nothing matches.
        if ((error as { status?: number }).status === 1) return []
        throw error
      }
    })

const usesDsh = roles.worker === "dsh"
const dshKey = shellEnv.env.DEEPSEEK_API_KEY ?? ""
let dsh: ReturnType<typeof findDsh> | null = null
const problems: Array<string> = []
if (usesDsh) {
  mkdirSync(runDir, { recursive: true, mode: 0o700 })
  dsh = findDsh(shellEnv.env.PATH ?? "", runDir)
  if ("problem" in dsh) problems.push(`dsh: ${dsh.problem}`)
  else {
    const problem = checkDshProgram(dsh.program)
    if (problem !== null) problems.push(`dsh: ${problem}`)
  }
  if (dshKey === "") problems.push("DEEPSEEK_API_KEY is not set in your login shell")
}
const claudeKey = shellEnv.env.ANTHROPIC_API_KEY ?? ""
if (claudeKeyed && claudeKey === "") problems.push("ANTHROPIC_API_KEY is not set in your login shell")
const claudeSeen = claudeKeyed && claudeKey !== "" ? keySeenIn(claudeKey) : []
if (claudeSeen.length > 0)
  problems.push(
    `the Anthropic key appears in ${claudeSeen.length} file(s) of Claude Code's or Codex's records (paths only): ${claudeSeen.join(", ")}. Use a new key that has never been shown.`,
  )
const seen = usesDsh && dshKey !== "" ? keySeenIn(dshKey) : []
if (seen.length > 0)
  problems.push(
    `the DeepSeek key appears in ${seen.length} file(s) of Claude Code's or Codex's records (paths only): ${seen.join(", ")}. Use a new key that has never been shown.`,
  )

const watched = [HOME, CODEX_HOME, join(HOME, ".claude"), ...new Set(["/tmp", tmpdir()].map((f) => realpathSync(f)))]
const lines = [
  `${checkOnly ? "Check only" : "M8 real run"} (${pairing}): lead ${roles.lead}, two ${roles.worker} workers, reviewer ${roles.reviewer}.`,
  `  Node: ${process.version} (ok)`,
  `  claude: ${versions.claude}${versions.claude === CLIS.claude.tested ? "" : ` (NOT the tested ${CLIS.claude.tested})`}, model ${models.claude}`,
  `  codex:  ${versions.codex}${versions.codex === CLIS.codex.tested ? "" : ` (NOT the tested ${CLIS.codex.tested})`}, model ${models.codex}`,
  ...(usesDsh
    ? [
        `  dsh: ${dsh !== null && !("problem" in dsh) ? `found, version ${DSH_TESTED_VERSION} as tested, C3Code's ask plugin and patch as tested` : "PROBLEM"}`,
        `  DEEPSEEK_API_KEY: ${dshKey === "" ? "NOT SET" : "set (not shown), given to dsh alone"}; seen before in records: ${seen.length} file(s)`,
      ]
    : []),
  claudeKeyed
    ? `  Sign-in: Codex: your existing login (${CODEX_HOME} as it is); Claude: ANTHROPIC_API_KEY ${claudeKey === "" ? "NOT SET" : "set (not shown), given to Claude's bridge alone, billed to your API account"}; seen before in records: ${claudeSeen.length} file(s)`
    : `  Sign-in: your existing logins (Codex: ${CODEX_HOME} as it is; Claude: your own login).`,
  `  Shell environment: ${shellEnv.source}, ${Object.keys(shellEnv.env).length} variables; ${secrets.length} credential value(s) looked for in the run's files (names: ${secrets.map((s) => s.name).join(", ") || "none"})`,
  `  Run folder: ${runDir}`,
  `  New entries reported in: ${watched.join(", ")}${ignoreNew === undefined ? "" : ` (ignoring /${ignoreNew}/)`}`,
  "  Answers: automatic, by the run's rules; nothing to type.",
  ...problems.map((p) => `  PROBLEM: ${p}`),
  "",
]
process.stdout.write(lines.join("\n"))
if (untested.length > 0)
  process.stdout.write(
    `Warning: ${untested.join(" and ")} is not the tested version; the run is still allowed (decision D).\n`,
  )
if (checkOnly) {
  // Only the dsh check wrote here (its ask patch); a check leaves no run folder behind.
  rmSync(runDir, { recursive: true, force: true })
  process.stdout.write(
    problems.length === 0 ? "Check only: no agent or model was started. OK.\n" : "Check only: NOT ready.\n",
  )
  process.exit(problems.length === 0 ? 0 : 1)
}
if (problems.length > 0) fail(problems.join("; "))

process.stdout.write(
  `THIS USES THE MODELS (${claudeKeyed ? "Claude: your Anthropic API key, billed per token; Codex: your subscription" : "your subscriptions"}; dsh uses the DeepSeek API). The team stops on its own limits:\n` +
    "at most 3 agents besides the lead, 2 reworks, 30 minutes per agent. The run gives up after 45 minutes.\n\n",
)
mkdirSync(join(runDir, "homes"), { recursive: true, mode: 0o700 })
const report = join(runDir, "bridge-{launch}.json")
const bridge = (provider: "claude" | "codex"): Program => ({
  command: process.execPath,
  args: [
    join(AGENTS, `${provider}-bridge.ts`),
    "--cli",
    CLIS[provider].path,
    "--model",
    models[provider]!,
    "--home-root",
    join(runDir, "homes"),
    "--report",
    report,
    ...(provider === "claude" && claudeKeyed
      ? ["--auth", "api-key"]
      : [
          "--auth",
          "subscription",
          "--home-mode",
          "shared",
          ...(provider === "codex" ? ["--codex-home", CODEX_HOME] : ["--user-home", HOME]),
        ]),
  ],
})
const started = Date.now()
const result = await runM8({
  roles,
  runDir,
  providers: {
    claude: bridge("claude"),
    codex: bridge("codex"),
    ...(dsh !== null && !("problem" in dsh) ? { dsh: dsh.program } : {}),
  },
  ...(dsh !== null && !("problem" in dsh) ? { providerEnv: { dsh: dsh.env } } : {}),
  ...(claudeKeyed ? { secretEnv: { claude: "ANTHROPIC_API_KEY" } } : {}),
  serverEnv: shellEnv.env,
  secrets,
  watched,
  ...(ignoreNew === undefined ? {} : { ignoreNew: new RegExp(ignoreNew) }),
  changedElsewhere: () => [
    ...changedSince(CODEX_HOME, started, 6, (p) => !p.endsWith("auth.json")),
    ...changedSince(join(HOME, ".claude", "projects"), started, 2, (p) => p.includes("m8-e2e-runs")),
  ],
  reportPattern: report,
  timeoutMs: 45 * 60_000,
  pollMs: 500,
  say: (line) => process.stdout.write(`${line}\n`),
})
for (const c of result.checks) process.stdout.write(`${c.ok ? "PASS" : "FAIL"}  ${c.id}: ${c.detail}\n`)
process.stdout.write(`\nM8 ${pairing} ${result.passed ? "passed" : "did not pass"}. Record: ${result.recordPath}\n`)
process.exit(result.passed ? 0 : 1)
