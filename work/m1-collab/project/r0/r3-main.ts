/**
 * Runs R3 (REAL-TEST-PLAN.md 4.4) for one pairing, in the user's own terminal:
 *
 *   node r0/main.ts --stage r3 --lead claude|codex --claude-model <id> --codex-model <id>
 *
 * The logins are the user's existing ones, as in R2. The plan is approved, any question
 * passed to the user is answered, and the team continues after the stop and after the
 * restart, only by what the user types here.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { createInterface } from "node:readline/promises"
import { captureShellEnv } from "../src/shellEnv.ts"
import { CLI, cliVersion, NODE } from "./clis.ts"
import type { RealProvider } from "./r0.ts"
import { pairing } from "./r2.ts"
import { QUIET_MS, R3_TURN_LIMITS, runR3 } from "./r3.ts"

const resultsDir = resolve(import.meta.dirname, "../../results/r0-runs")
const USER_CODEX_HOME = join(homedir(), ".codex")
const PROVIDERS: ReadonlyArray<RealProvider> = ["claude", "codex"]

const fail = (message: string): never => {
  process.stderr.write(`R3 did not start: ${message}\n`)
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
if (process.platform !== "darwin") fail("R3 checks processes on macOS only")
if (process.version !== NODE) fail(`run it with Node ${NODE}, not ${process.version}`)
if (!process.stdin.isTTY || !process.stdout.isTTY) fail("run it in a terminal, so you can approve and continue")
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
const yesOrNo = async (prompt: string) => {
  for (;;) {
    const answer = await ask(prompt)
    if (answer === "yes" || answer === "no") return answer === "yes"
  }
}

process.stdout.write(
  [
    `R3 stop and continue: lead ${roles.lead}, worker ${roles.worker}, reviewer ${roles.reviewer}. Node ${process.version}.`,
    `  claude: ${versions.claude}, model ${models.claude}`,
    `  codex:  ${versions.codex}, model ${models.codex}`,
    "Sign-in: your existing logins only, as in R2. R3 writes nothing to ~/.codex or ~/.claude.",
    "",
    "It runs R2's made-up goal. On the way it sends your plan decision and the worker's question again",
    "with the same ids, stops the team during the worker's turn, and later kills the C3Code server during",
    "the reviewer's turn and starts it again. Each time, it checks that nothing is left running and that",
    `nothing continues by itself for ${QUIET_MS / 1000} s, then asks YOU here whether to continue. Continuing starts`,
    "a new session for each agent with the team's state so far; the old conversations are not resumed.",
    `THIS USES BOTH MODELS, about 12 turns. Limits: lead ${R3_TURN_LIMITS.lead} turns, worker ${R3_TURN_LIMITS.worker}, reviewer`,
    `${R3_TURN_LIMITS.reviewer}, Claude $0.50 per agent session (API-price estimate), 30 minutes not counting your answers.`,
    "Temporary files are searched for secrets and then deleted.",
    "",
  ].join("\n"),
)
if ((await ask("Type yes to start: ")) !== "yes") fail("not confirmed")

const workDir = mkdtempSync(join(tmpdir(), "c3-r3-"))
let code = 1
try {
  const shellEnv = await captureShellEnv()
  process.stdout.write(
    `Environment for the CLIs: ${shellEnv.source === "login shell" ? "your login shell's" : "this terminal's (your login shell could not be read)"}, ${Object.keys(shellEnv.env).length} variables; C3Code sets the login and its own variables.\n`,
  )
  process.stdout.write("Running. You will be asked to decide on the plan here.\n")
  const result = await runR3({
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
      if (await yesOrNo("Type yes to approve it, or no to reject it: ")) return { approve: true, note: null }
      const note = await ask("Why (one line, sent to the lead): ")
      return { approve: false, note: note === "" ? null : note }
    },
    answerUser: async (question) => {
      process.stdout.write(`\nThe lead passed a question to you:\n${question}\n`)
      for (;;) {
        const answer = await ask("Your answer (one line, sent to the lead): ")
        if (answer !== "") return answer
      }
    },
    confirmContinue: async (after) => {
      process.stdout.write(
        after === "stop"
          ? "\nR3 stopped the team during the worker's turn, and the checks after the stop are done.\nContinuing starts the lead and the worker again, each in a new session.\n"
          : "\nR3 killed the C3Code server during the reviewer's turn and started it again; the checks after the restart are done.\nContinuing starts the lead and the reviewer again, each in a new session.\n",
      )
      return yesOrNo("Type yes to continue the team, or no to end the run here: ")
    },
  })
  mkdirSync(resultsDir, { recursive: true, mode: 0o700 })
  const reportPath = join(resultsDir, `r3-${lead}-${new Date().toISOString().replace(/[:.]/g, "-")}.json`)
  writeFileSync(reportPath, result.text, { mode: 0o600 })
  for (const c of result.checks) process.stdout.write(`${c.ok ? "PASS" : "FAIL"}  ${c.id}: ${c.detail}\n`)
  process.stdout.write(`\nR3 ${result.passed ? "passed" : "did not pass"}. Report: ${reportPath}\n`)
  code = result.passed ? 0 : 1
} catch (error) {
  process.stderr.write(`R3 stopped with an error: ${error instanceof Error ? error.message : String(error)}\n`)
} finally {
  rmSync(workDir, { recursive: true, force: true })
}
process.exit(code)
