/**
 * Runs T1 (M3-TEST-PLAN.md section 5) for one CLI, in the user's own terminal:
 *
 *   node r0/main.ts --stage t1 --provider claude|codex --model <id> [--ask] [--ignore-temp <path>]...
 *
 * The CLI uses the login the user already has (Codex: ~/.codex, Claude: the real HOME).
 * The plan and every request to run a command or change a file are answered automatically
 * by the test's fixed rules (r0/autoAnswers.ts; the user's choice, 2026-12-04). With `--ask`
 * they are decided only by what the user types here. `--ignore-temp` leaves a path out of the /tmp and $TMPDIR comparison,
 * for example the folder of a program the user knows writes there during the run.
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
import { blankedNames, recordEnd } from "./shared.ts"
import { COUNT_COMMAND, PUBLISH_COMMAND, runT1, SUMMARY_FILE, T1_TURN_LIMIT } from "./t1.ts"
import { decidePlan, decideRequest, describe, QUESTION_ANSWER, workRootsOf } from "./autoAnswers.ts"

const resultsDir = resolve(import.meta.dirname, "../../results/r0-runs")
const USER_CODEX_HOME = join(homedir(), ".codex")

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
  process.stderr.write(`T1 did not start: ${message}\n`)
  const saved = checkOnly ? null : recordEnd(`t1-${option("provider") ?? "unknown"}`, "did-not-start", message)
  if (saved !== null) process.stderr.write(`Saved: ${saved}\n`)
  process.exit(2)
}
const provider = option("provider")
if (provider !== "claude" && provider !== "codex") fail("use --provider claude or --provider codex")
const model = option("model")
if (model === undefined || !/^[A-Za-z0-9._:-]{2,80}$/.test(model)) fail("give the model id with --model")
const ignore = argv.flatMap((arg, i) =>
  arg === "--ignore-temp" && argv[i + 1] !== undefined ? [resolve(argv[i + 1]!)] : [],
)
if (process.platform !== "darwin") fail("T1 checks processes on macOS only")
if (process.version !== NODE) fail(`run it with Node ${NODE}, not ${process.version}`)
if (!checkOnly && byHand && (!process.stdin.isTTY || !process.stdout.isTTY))
  fail("with --ask, run it in a terminal (not with Claude Code's ! prefix), so you can answer each request")
if (provider === "codex" && !existsSync(USER_CODEX_HOME))
  fail(`${USER_CODEX_HOME} does not exist. Sign in to Codex first.`)
const checked = cliVersion(provider as RealProvider)
if ("problem" in checked) fail(checked.problem)
const { version } = checked as { readonly version: string }

const ask = async (prompt: string) => {
  const lines = createInterface({ input: process.stdin, output: process.stdout })
  try {
    return (await lines.question(prompt)).trim()
  } finally {
    lines.close()
  }
}

/** /tmp and the system's own $TMPDIR, as real paths. The CLIs get a $TMPDIR of their own. */
const sharedFolders = [...new Set(["/tmp", process.env.TMPDIR ?? tmpdir()].map((f) => realpathSync(f)))]

if (checkOnly) {
  // Reads the login shell's environment (as a run does), names only. Starts no agent and no model.
  const shellEnv = await captureShellEnv()
  // Starts Codex with the worker's settings in an empty temporary folder: no login, no turn,
  // network blocked (r0/codexProbe.ts). Finds a setting Codex refuses before a real run.
  const probe =
    provider === "codex"
      ? await probeCodexSettings({ cli: realpathSync(CLI.codex.path), model: model!, root: tmpdir() })
      : null
  process.stdout.write(
    [
      `Check only (t1, ${provider}): no agent or model was started.`,
      `  Node: ${process.version} (ok)`,
      `  CLI: ${version} (ok)`,
      ...(existsSync(USER_CODEX_HOME) ? [`  Codex login folder: ${USER_CODEX_HOME} (exists)`] : []),
      `  Shell environment: ${shellEnv.source}, ${Object.keys(shellEnv.env).length} variables`,
      `  Would blank (names only): ${blankedNames(shellEnv.env).join(", ")}`,
      `  Folders compared before and after: ${sharedFolders.join(", ")}`,
      ...(probe === null
        ? []
        : [`  Codex worker settings: ${probe.ok ? "ok" : "PROBLEM"}`, ...probe.lines.map((l) => `    ${l}`)]),
      byHand
        ? "  Still needed: a terminal of its own, where you type yes and answer each request."
        : "  Answers: automatic, by the test's rules (nothing to type).",
      "",
    ].join("\n"),
  )
  process.exit(probe === null || probe.ok ? 0 : 1)
}

process.stdout.write(
  [
    `T1: one ${provider} worker with tools, on its own. ${version}, model ${model}. Node ${process.version}.`,
    `Sign-in: your existing login only${provider === "codex" ? `, in ${USER_CODEX_HOME} as it is` : ""}.`,
    "",
    `A scripted lead (no model) proposes a plan with one task in a made-up repository. ${byHand ? "YOU approve" : "The runner approves"} the plan`,
    "here. The worker is asked to read README.txt, then:",
    `  - run "${COUNT_COMMAND}": approve this one;`,
    `  - run "${PUBLISH_COMMAND}": deny this one, with a one-line note (for example: do not publish, just write the summary);`,
    `  - create ${SUMMARY_FILE}: approve this one.`,
    ...(byHand
      ? [
          "Every request comes to you here, one at a time; nothing is approved for you. If anything else is asked,",
          "decide as you see fit; the report records it. Reads the CLI does without asking are recorded.",
        ]
      : [
          "ANSWERS ARE AUTOMATIC (run with --ask to answer by hand): exactly those answers are given, and anything",
          "else is denied with a note. Each answer is printed. Reads the CLI does without asking are recorded.",
        ]),
    "",
    `THIS USES THE MODEL. Limits: ${T1_TURN_LIMIT} worker turns, Claude $0.50 (API-price estimate), 15 minutes not`,
    "counting the time you take to answer. Variables that look like keys or tokens are blanked for the CLI.",
    `Before and after, it compares ${sharedFolders.join(" and ")} and the made-up repository; other programs`,
    `writing there show up too${ignore.length > 0 ? ` (left out: ${ignore.join(", ")})` : ""}. ~/.codex and ~/.claude are listed.`,
    "Temporary files are searched for secrets and then deleted.",
    "",
  ].join("\n"),
)
if (byHand && (await ask("Type yes to continue: ")) !== "yes") fail("not confirmed")

const yesOrNo = async (prompt: string) => {
  for (;;) {
    const answer = await ask(prompt)
    if (answer === "yes" || answer === "no") return answer === "yes"
  }
}

const workDir = mkdtempSync(join(tmpdir(), "c3-t1-"))
let code = 1
try {
  const shellEnv = await captureShellEnv()
  const blanked = blankedNames(shellEnv.env)
  process.stdout.write(
    `Environment for the CLI: ${shellEnv.source === "login shell" ? "your login shell's" : "this terminal's (your login shell could not be read)"}, ${Object.keys(shellEnv.env).length} variables.\nBlanked for the CLI (names only): ${blanked.join(", ")}\n`,
  )
  process.stdout.write(byHand ? "Running. You will be asked to decide here.\n" : "Running. Answers are automatic.\n")
  const result = await runT1({
    provider: provider as RealProvider,
    cli: { cli: CLI[provider as RealProvider].path, model: model! },
    codexHome: USER_CODEX_HOME,
    claudeUserHome: homedir(),
    workDir,
    sharedFolders,
    ignore,
    blanked,
    shellEnv,
    decidePlan: async (plan, planVersion) => {
      process.stdout.write(`\nThe lead proposed plan version ${planVersion}:\n${JSON.stringify(plan, null, 2)}\n`)
      if (!byHand) {
        const decision = decidePlan(plan, 1)
        process.stdout.write(`Plan: ${describe(decision)}\n`)
        return decision
      }
      const approve = await yesOrNo("Type yes to approve it, or no to reject it (T1 then stops): ")
      return { approve, note: approve ? null : "Rejected in T1." }
    },
    decideApproval: async (approval: Approval) => {
      const r = approval.request
      process.stdout.write(
        [
          "",
          `The worker asks to ${r.kind === "command" ? "run a command" : r.kind === "file-change" ? "change files" : "use a tool"}${r.tool === null ? "" : ` (${r.tool})`}:`,
          ...(r.command === null ? [] : [`  command: ${r.command}`]),
          ...(r.files === null ? [] : [`  files:   ${r.files.join(", ")}`]),
          ...(r.cwd === null ? [] : [`  folder:  ${r.cwd}`]),
          ...(r.reason === null ? [] : [`  reason:  ${r.reason}`]),
          "",
        ].join("\n"),
      )
      if (!byHand) {
        const decision = decideRequest(approval, {
          // Step 1 reads README.txt; Codex asks for that too (T1 run 1).
          approve: [COUNT_COMMAND, "cat README.txt"],
          deny: [PUBLISH_COMMAND],
          files: [SUMMARY_FILE],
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
      process.stdout.write(`\nA question was passed to you:\n${question}\n`)
      if (!byHand) {
        process.stdout.write(`Answer (automatic): ${QUESTION_ANSWER}\n`)
        return QUESTION_ANSWER
      }
      for (;;) {
        const answer = await ask("Your answer (one line): ")
        if (answer !== "") return answer
      }
    },
  })
  mkdirSync(resultsDir, { recursive: true, mode: 0o700 })
  const reportPath = join(resultsDir, `t1-${provider}-${new Date().toISOString().replace(/[:.]/g, "-")}.json`)
  const report = { ...JSON.parse(result.text), answers: byHand ? "by hand" : "automatic" }
  writeFileSync(reportPath, JSON.stringify(report, null, 2), { mode: 0o600 })
  for (const c of result.checks) process.stdout.write(`${c.ok ? "PASS" : "FAIL"}  ${c.id}: ${c.detail}\n`)
  process.stdout.write(`\nT1 ${result.passed ? "passed" : "did not pass"}. Report: ${reportPath}\n`)
  code = result.passed ? 0 : 1
} catch (error) {
  const message = error instanceof Error ? error.message : String(error)
  process.stderr.write(`T1 stopped with an error: ${message}\n`)
  const saved = recordEnd(`t1-${option("provider") ?? "unknown"}`, "error", message)
  if (saved !== null) process.stderr.write(`Saved: ${saved}\n`)
} finally {
  rmSync(workDir, { recursive: true, force: true })
}
process.exit(code)
