/**
 * Runs R2 (REAL-TEST-PLAN.md 4.3) for one pairing, in the user's own terminal:
 *
 *   node r0/main.ts --stage r2 --lead claude|codex --claude-model <id> --codex-model <id>
 *
 * Both CLIs use the logins the user already has (Codex: ~/.codex, Claude: the real HOME),
 * as in R1. The plan is approved, and any question passed to the user is answered, only
 * by what the user types here.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { createInterface } from "node:readline/promises"
import { CLI, cliVersion, NODE } from "./clis.ts"
import type { RealProvider } from "./r0.ts"
import { captureShellEnv } from "../src/shellEnv.ts"
import { pairing, runR2, TURN_LIMITS } from "./r2.ts"

const resultsDir = resolve(import.meta.dirname, "../../results/r0-runs")
const USER_CODEX_HOME = join(homedir(), ".codex")
const PROVIDERS: ReadonlyArray<RealProvider> = ["claude", "codex"]

const fail = (message: string): never => {
  process.stderr.write(`R2 did not start: ${message}\n`)
  process.exit(2)
}

const argv = process.argv.slice(2)
const option = (name: string) => {
  const at = argv.indexOf(`--${name}`)
  return at === -1 ? undefined : argv[at + 1]
}
const lead = option("lead")
if (lead !== "claude" && lead !== "codex") fail("use --lead claude or --lead codex")
const models = Object.fromEntries(PROVIDERS.map((p) => [p, option(`${p}-model`)])) as Record<RealProvider, string>
for (const p of PROVIDERS)
  if (models[p] === undefined || !/^[A-Za-z0-9._:-]{2,80}$/.test(models[p])) fail(`give the model id with --${p}-model`)
if (process.platform !== "darwin") fail("R2 checks processes on macOS only")
if (process.version !== NODE) fail(`run it with Node ${NODE}, not ${process.version}`)
if (!process.stdin.isTTY || !process.stdout.isTTY) fail("run it in a terminal, so you can approve the plan")
if (!existsSync(USER_CODEX_HOME)) fail(`${USER_CODEX_HOME} does not exist. Sign in to Codex first.`)
const versions = Object.fromEntries(
  PROVIDERS.map((p) => {
    const checked = cliVersion(p)
    if ("problem" in checked) fail(checked.problem)
    return [p, (checked as { readonly version: string }).version]
  }),
) as Record<RealProvider, string>

const roles = pairing(lead as RealProvider)
const ask = async (prompt: string) => {
  const lines = createInterface({ input: process.stdin, output: process.stdout })
  try {
    return (await lines.question(prompt)).trim()
  } finally {
    lines.close()
  }
}

process.stdout.write(
  [
    `R2 collaboration: lead ${roles.lead}, worker ${roles.worker}, reviewer ${roles.reviewer}. Node ${process.version}.`,
    `  claude: ${versions.claude}, model ${models.claude}`,
    `  codex:  ${versions.codex}, model ${models.codex}`,
    `Sign-in: your existing logins only. Codex uses ${USER_CODEX_HOME} as it is (R2 writes nothing there and`,
    "removes nothing; Codex still loads your global AGENTS.md). Claude uses your existing login, with no",
    "settings files loaded, and R2 writes nothing to ~/.claude.",
    "",
    "It starts a team with a made-up goal: the lead proposes a plan, YOU approve it here, a worker writes",
    "one tagline after asking the lead one question, and a reviewer checks it. Then the team stops and",
    "tools, turns, processes, credentials and usage are checked.",
    `THIS USES BOTH MODELS, about 8 turns, and counts against your plans' limits. Limits: lead ${TURN_LIMITS.lead}`,
    `turns, worker and reviewer ${TURN_LIMITS.worker} each, Claude $0.50 per agent (API-price estimate), 20 minutes`,
    "not counting the time you take to answer.",
    "Temporary files are searched for secrets and then deleted.",
    "",
  ].join("\n"),
)
if ((await ask("Type yes to continue: ")) !== "yes") fail("not confirmed")

const workDir = mkdtempSync(join(tmpdir(), "c3-r2-"))
let code = 1
try {
  const shellEnv = await captureShellEnv()
  process.stdout.write(
    `Environment for the CLIs: ${shellEnv.source === "login shell" ? "your login shell's" : "this terminal's (your login shell could not be read)"}, ${Object.keys(shellEnv.env).length} variables; C3Code sets the login and its own variables.\n`,
  )
  process.stdout.write("Running. You will be asked to decide on the plan here.\n")
  const result = await runR2({
    lead: lead as RealProvider,
    clis: {
      claude: { cli: CLI.claude.path, model: models.claude },
      codex: { cli: CLI.codex.path, model: models.codex },
    },
    codexHome: USER_CODEX_HOME,
    claudeUserHome: homedir(),
    workDir,
    shellEnv,
    decidePlan: async (plan, version) => {
      process.stdout.write(`\nThe lead proposed plan version ${version}:\n${JSON.stringify(plan, null, 2)}\n`)
      for (;;) {
        const answer = await ask("Type yes to approve it, or no to reject it: ")
        if (answer === "yes") return { approve: true, note: null }
        if (answer === "no") {
          const note = await ask("Why (one line, sent to the lead): ")
          return { approve: false, note: note === "" ? null : note }
        }
      }
    },
    answerUser: async (question) => {
      process.stdout.write(`\nThe lead passed a question to you:\n${question}\n`)
      for (;;) {
        const answer = await ask("Your answer (one line, sent to the lead): ")
        if (answer !== "") return answer
      }
    },
  })
  mkdirSync(resultsDir, { recursive: true, mode: 0o700 })
  const reportPath = join(resultsDir, `r2-${lead}-${new Date().toISOString().replace(/[:.]/g, "-")}.json`)
  writeFileSync(reportPath, result.text, { mode: 0o600 })
  for (const c of result.checks) process.stdout.write(`${c.ok ? "PASS" : "FAIL"}  ${c.id}: ${c.detail}\n`)
  process.stdout.write(`\nR2 ${result.passed ? "passed" : "did not pass"}. Report: ${reportPath}\n`)
  code = result.passed ? 0 : 1
} catch (error) {
  process.stderr.write(`R2 stopped with an error: ${error instanceof Error ? error.message : String(error)}\n`)
} finally {
  rmSync(workDir, { recursive: true, force: true })
}
process.exit(code)
