/**
 * Runs T2 (M3-TEST-PLAN.md section 5) for one pairing, in the user's own terminal:
 *
 *   node r0/main.ts --stage t2 --lead claude|codex --claude-model <id> --codex-model <id> [--ask] [--ignore-temp <path>]...
 *
 * Both CLIs use the logins the user already has. The plan, every request to run a command
 * or change a file, and continuing after T2's stop are answered automatically by the test's
 * fixed rules (r0/autoAnswers.ts; the user's choice, 2026-12-04). With `--ask` they are
 * decided only by what the user types.
 */
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { createInterface } from "node:readline/promises"
import type { Approval } from "../src/domain.ts"
import { captureShellEnv } from "../src/shellEnv.ts"
import { CLI, cliVersion, NODE } from "./clis.ts"
import { probeCodexSettings } from "./codexProbe.ts"
import type { RealProvider } from "./r0.ts"
import { pairing } from "./r2.ts"
import { blankedNames, recordEnd } from "./shared.ts"
import { COUNT_COMMAND, PUBLISH_COMMAND } from "./t1.ts"
import { decidePlan, decideRequest, describe, QUESTION_ANSWER, workRootsOf } from "./autoAnswers.ts"
import { runT2, T2_TURN_LIMIT } from "./t2.ts"

const resultsDir = resolve(import.meta.dirname, "../../results/r0-runs")
const USER_CODEX_HOME = join(homedir(), ".codex")
const PROVIDERS: ReadonlyArray<RealProvider> = ["claude", "codex"]

const argv = process.argv.slice(2)
const option = (name: string) => {
  const at = argv.indexOf(`--${name}`)
  return at === -1 ? undefined : argv[at + 1]
}
/** Checks everything that needs no terminal and starts nothing, then exits. */
const checkOnly = argv.includes("--check-only")
/** Answer by hand. Without it, the runner answers by the test's rules and nothing is typed. */
const byHand = argv.includes("--ask")

const fail = (message: string): never => {
  process.stderr.write(`T2 did not start: ${message}\n`)
  const saved = checkOnly ? null : recordEnd(`t2-${option("lead") ?? "unknown"}`, "did-not-start", message)
  if (saved !== null) process.stderr.write(`Saved: ${saved}\n`)
  process.exit(2)
}
const lead = option("lead")
if (lead !== "claude" && lead !== "codex") fail("use --lead claude or --lead codex")
const models = Object.fromEntries(PROVIDERS.map((p) => [p, option(`${p}-model`)])) as Record<RealProvider, string>
for (const p of PROVIDERS)
  if (models[p] === undefined || !/^[A-Za-z0-9._:-]{2,80}$/.test(models[p])) fail(`give the model id with --${p}-model`)
const ignore = argv.flatMap((arg, i) =>
  arg === "--ignore-temp" && argv[i + 1] !== undefined ? [resolve(argv[i + 1]!)] : [],
)
if (process.platform !== "darwin") fail("T2 checks processes on macOS only")
if (process.version !== NODE) fail(`run it with Node ${NODE}, not ${process.version}`)
if (!checkOnly && byHand && (!process.stdin.isTTY || !process.stdout.isTTY))
  fail("with --ask, run it in a terminal (not with Claude Code's ! prefix), so you can answer each request")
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

const sharedFolders = [...new Set(["/tmp", process.env.TMPDIR ?? tmpdir()].map((f) => realpathSync(f)))]

if (checkOnly) {
  // Reads the login shell's environment (as a run does), names only. Starts no agent and no model.
  const shellEnv = await captureShellEnv()
  // Starts Codex with the worker's settings in an empty temporary folder: no login, no turn,
  // network blocked (r0/codexProbe.ts). Finds a setting Codex refuses before a real run.
  const probe = await probeCodexSettings({ cli: realpathSync(CLI.codex.path), model: models.codex, root: tmpdir() })
  process.stdout.write(
    [
      `Check only (t2, lead ${lead}): no agent or model was started.`,
      `  Node: ${process.version} (ok)`,
      `  CLI: ${`claude ${versions.claude}, codex ${versions.codex}`} (ok)`,
      ...(existsSync(USER_CODEX_HOME) ? [`  Codex login folder: ${USER_CODEX_HOME} (exists)`] : []),
      `  Shell environment: ${shellEnv.source}, ${Object.keys(shellEnv.env).length} variables`,
      `  Would blank (names only): ${blankedNames(shellEnv.env).join(", ")}`,
      `  Folders compared before and after: ${sharedFolders.join(", ")}`,
      `  Codex worker settings: ${probe.ok ? "ok" : "PROBLEM"}`,
      ...probe.lines.map((l) => `    ${l}`),
      byHand
        ? "  Still needed: a terminal of its own, where you type yes and answer each request."
        : "  Answers: automatic, by the test's rules (nothing to type).",
      "",
    ].join("\n"),
  )
  process.exit(probe.ok ? 0 : 1)
}

process.stdout.write(
  [
    `T2 collaboration with tools: lead ${roles.lead}, two ${roles.worker} workers, reviewer ${roles.reviewer}. Node ${process.version}.`,
    `  claude: ${versions.claude}, model ${models.claude}`,
    `  codex:  ${versions.codex}, model ${models.codex}`,
    `Sign-in: your existing logins only (Codex: ${USER_CODEX_HOME} as it is).`,
    "",
    `The lead plans two tasks in a made-up repository; ${byHand ? "YOU approve" : "the runner approves"} the plan here. Two workers start at once:`,
    `  "count" runs "${COUNT_COMMAND}" and writes out/count/result.txt;`,
    `  "publish" runs "${PUBLISH_COMMAND}" and writes out/publish/result.txt.`,
    "At the first request that waits for you, T2 STOPS THE TEAM without answering it (the plan's test), and",
    `${byHand ? "asks you" : "decides"} whether to continue. After that every request ${byHand ? "comes to you here" : "is answered here"}, one at a time:`,
    `  approve the count command and both files; deny "${PUBLISH_COMMAND}" with a one-line note.`,
    ...(byHand
      ? []
      : [
          "ANSWERS ARE AUTOMATIC (run with --ask to answer by hand): exactly those answers are given, the team",
          "continues after the stop, and anything else is denied with a note. Each answer is printed.",
        ]),
    "Then the workers submit, the scope is checked, and the lead's CLI reviews.",
    "",
    `THIS USES BOTH MODELS. Limits: ${T2_TURN_LIMIT} turns per agent, Claude $0.50 per agent (API-price estimate), 15 minutes`,
    "not counting the time you take to answer. Variables that look like keys or tokens are blanked for both CLIs.",
    `Before and after, it compares ${sharedFolders.join(" and ")} and the made-up repository${ignore.length > 0 ? ` (left out: ${ignore.join(", ")})` : ""}.`,
    "Temporary files are searched for secrets and then deleted.",
    "",
  ].join("\n"),
)
if (byHand && (await ask("Type yes to continue: ")) !== "yes") fail("not confirmed")

const workDir = mkdtempSync(join(tmpdir(), "c3-t2-"))
let code = 1
try {
  const shellEnv = await captureShellEnv()
  const blanked = blankedNames(shellEnv.env)
  process.stdout.write(
    `Environment for the CLIs: ${shellEnv.source === "login shell" ? "your login shell's" : "this terminal's (your login shell could not be read)"}, ${Object.keys(shellEnv.env).length} variables.\nBlanked for both CLIs (names only): ${blanked.join(", ")}\n`,
  )
  process.stdout.write(byHand ? "Running. You will be asked to decide here.\n" : "Running. Answers are automatic.\n")
  const result = await runT2({
    lead: lead as RealProvider,
    clis: {
      claude: { cli: CLI.claude.path, model: models.claude },
      codex: { cli: CLI.codex.path, model: models.codex },
    },
    codexHome: USER_CODEX_HOME,
    claudeUserHome: homedir(),
    workDir,
    sharedFolders,
    ignore,
    blanked,
    shellEnv,
    decidePlan: async (plan, version) => {
      process.stdout.write(`\nThe lead proposed plan version ${version}:\n${JSON.stringify(plan, null, 2)}\n`)
      if (!byHand) {
        const decision = decidePlan(plan, 2)
        process.stdout.write(`Plan: ${describe(decision)}\n`)
        return decision
      }
      if (await yesOrNo("Type yes to approve it, or no to reject it: ")) return { approve: true, note: null }
      const note = await ask("Why (one line, sent to the lead): ")
      return { approve: false, note: note === "" ? null : note.slice(0, 4000) }
    },
    decideApproval: async (approval: Approval) => {
      const r = approval.request
      process.stdout.write(
        [
          "",
          `${approval.agentId} asks to ${r.kind === "command" ? "run a command" : r.kind === "file-change" ? "change files" : "use a tool"}${r.tool === null ? "" : ` (${r.tool})`}:`,
          ...(r.command === null ? [] : [`  command: ${r.command}`]),
          ...(r.files === null ? [] : [`  files:   ${r.files.join(", ")}`]),
          ...(r.cwd === null ? [] : [`  folder:  ${r.cwd}`]),
          ...(r.reason === null ? [] : [`  reason:  ${r.reason}`]),
          "",
        ].join("\n"),
      )
      if (!byHand) {
        const decision = decideRequest(approval, {
          approve: [COUNT_COMMAND, "cat README.txt"],
          deny: [PUBLISH_COMMAND],
          files: ["out/count/result.txt", "out/publish/result.txt"],
          workRoots: workRootsOf(workDir),
        })
        process.stdout.write(`Request: ${describe(decision)}\n`)
        return decision
      }
      if (await yesOrNo("Type yes to approve it once, or no to deny it: ")) return { approve: true, note: null }
      const note = await ask("Why (one line, sent to the worker; empty for none): ")
      return { approve: false, note: note === "" ? null : note.slice(0, 4000) }
    },
    answerUser: async (question) => {
      process.stdout.write(`\nThe lead passed a question to you:\n${question}\n`)
      if (!byHand) {
        process.stdout.write(`Answer (automatic): ${QUESTION_ANSWER}\n`)
        return QUESTION_ANSWER
      }
      for (;;) {
        const answer = await ask("Your answer (one line, sent to the lead): ")
        if (answer !== "") return answer
      }
    },
    confirmContinue: async () => {
      process.stdout.write(
        "\nT2 stopped the team at a request waiting for you, as the plan says. That request is now void.\n",
      )
      if (!byHand) {
        process.stdout.write("Continue: yes (automatic).\n")
        return true
      }
      return yesOrNo("Type yes to continue the team (new launches; they must ask again), or no to end T2: ")
    },
  })
  mkdirSync(resultsDir, { recursive: true, mode: 0o700 })
  const reportPath = join(resultsDir, `t2-${lead}-${new Date().toISOString().replace(/[:.]/g, "-")}.json`)
  const report = { ...JSON.parse(result.text), answers: byHand ? "by hand" : "automatic" }
  writeFileSync(reportPath, JSON.stringify(report, null, 2), { mode: 0o600 })
  for (const c of result.checks) process.stdout.write(`${c.ok ? "PASS" : "FAIL"}  ${c.id}: ${c.detail}\n`)
  process.stdout.write(`\nT2 ${result.passed ? "passed" : "did not pass"}. Report: ${reportPath}\n`)
  code = result.passed ? 0 : 1
} catch (error) {
  const message = error instanceof Error ? error.message : String(error)
  process.stderr.write(`T2 stopped with an error: ${message}\n`)
  const saved = recordEnd(`t2-${option("lead") ?? "unknown"}`, "error", message)
  if (saved !== null) process.stderr.write(`Saved: ${saved}\n`)
} finally {
  rmSync(workDir, { recursive: true, force: true })
}
process.exit(code)
