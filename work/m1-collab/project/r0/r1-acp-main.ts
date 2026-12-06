/**
 * Runs M4's R1 for an ACP agent (M4-TEST-PLAN.md section 4), in the user's own terminal:
 *
 *   node r0/main.ts --stage r1 --provider dsh --dsh-mode read-only|workspace-write [--cancel]
 *   node r0/main.ts --stage r1 --provider agy [--cancel]
 *     [--check-only] [--ignore-temp <path>]...
 *
 * The agent is the worker of T1's made-up task (r0/t1.ts): a scripted lead with no model
 * gives it one task in a made-up repository; it should run one command (approved), try one
 * (denied, with a note sent as its next message) and write one file (approved). With
 * `--cancel`, the team is stopped while the first request waits (the plan's cancel run).
 * Answers are automatic, by the test's fixed rules (r0/autoAnswers.ts).
 *
 * dsh: THIS COSTS MONEY (DeepSeek API). The key is DEEPSEEK_API_KEY from the login shell
 * (decision 1) if it is set there, otherwise (or with `--paste-key`) typed here without showing. It is kept in memory and
 * goes only to dsh; it is never printed. The team stops if dsh reports more than $0.15.
 * Antigravity: runs with `--process-per-session` (R0: then C3Code's MCP goes over HTTP and
 * its credential is not stored in ~/.gemini), with the login it keeps itself and your quota.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { captureShellEnv } from "../src/shellEnv.ts"
import type { AcpProvider } from "./acp.ts"
import { AGY_OWN, type DshMode, findAcpAgent, NEVER_OPEN } from "./acpAgents.ts"
import { decidePlan, decideRequest, describe, QUESTION_ANSWER, workRootsOf } from "./autoAnswers.ts"
import { NODE } from "./clis.ts"
import { blankedNames, readHidden, recordEnd } from "./shared.ts"
import { COUNT_COMMAND, PUBLISH_COMMAND, runT1, SUMMARY_FILE, T1_TURN_LIMIT } from "./t1.ts"

const resultsDir = resolve(import.meta.dirname, "../../results/r0-runs")
/** M4 plan 4: at most $0.15 per R1 run; the team stops above this (dsh only; Antigravity spends quota, not money). */
const DSH_COST_LIMIT_USD = 0.15

const argv = process.argv.slice(2)
const option = (name: string) => {
  const at = argv.indexOf(`--${name}`)
  return at === -1 ? undefined : argv[at + 1]
}
const checkOnly = argv.includes("--check-only")
const cancel = argv.includes("--cancel")
const forcePaste = argv.includes("--paste-key")
const provider = option("provider") as AcpProvider
const dshMode = option("dsh-mode") as DshMode | undefined
const runName = `r1-${provider}${provider === "dsh" ? `-${dshMode ?? "unknown"}` : ""}${cancel ? "-cancel" : ""}`
const ignore = argv.flatMap((arg, i) =>
  arg === "--ignore-temp" && argv[i + 1] !== undefined ? [resolve(argv[i + 1]!)] : [],
)

let workDir: string | null = null
const fail = (message: string): never => {
  if (workDir !== null) rmSync(workDir, { recursive: true, force: true })
  process.stderr.write(`R1 did not start: ${message}\n`)
  const saved = checkOnly ? null : recordEnd(runName, "did-not-start", message)
  if (saved !== null) process.stderr.write(`Saved: ${saved}\n`)
  process.exit(2)
}

if (provider !== "dsh" && provider !== "agy") fail("use --provider dsh or --provider agy")
if (provider === "dsh" && dshMode !== "read-only" && dshMode !== "workspace-write")
  fail("for dsh, give --dsh-mode read-only or --dsh-mode workspace-write")
if (process.platform !== "darwin") fail("R1 checks processes on macOS only")
if (process.version !== NODE) fail(`run it with Node ${NODE}, not ${process.version}`)

const shellEnv = await captureShellEnv()
workDir = checkOnly ? null : mkdtempSync(join(tmpdir(), "c3-r1-acp-"))
const found = findAcpAgent(provider, shellEnv.env.PATH ?? "", workDir, {
  ...(provider === "agy" ? { agyFlags: ["--process-per-session"] } : {}),
  ...(dshMode === undefined ? {} : { dshMode }),
})
if ("problem" in found) fail(found.problem)
const setup = found as Exclude<typeof found, { readonly problem: string }>
const userFolders = [join(homedir(), ".dsh"), join(homedir(), ".gemini")]
const sharedFolders = [...new Set(["/tmp", process.env.TMPDIR ?? tmpdir()].map((f) => realpathSync(f)))]
const blanked = blankedNames(shellEnv.env)
const shellKey = provider === "dsh" && !forcePaste ? (shellEnv.env.DEEPSEEK_API_KEY ?? "") : ""
/** Without the variable in the login shell, the key is typed here. */
const pasteKey = provider === "dsh" && shellKey === ""
if (!checkOnly && pasteKey && (!process.stdin.isTTY || !process.stdout.isTTY))
  fail("run it in a terminal of its own, where you can type the DeepSeek key without showing it")

if (checkOnly) {
  process.stdout.write(
    [
      `Check only (R1, ${provider}${cancel ? ", cancel run" : ""}): no agent or model was started.`,
      `  Node: ${process.version} (ok)`,
      `  Agent: ${setup.versionLine} (ok)`,
      `  Command: ${setup.agent.join(" ")}`,
      `  Variables set for it (names only): ${Object.keys(setup.providerEnv).join(", ")}`,
      `  Blanked (names only): ${blanked.join(", ") || "none"}`,
      `  Shell environment: ${shellEnv.source}, ${Object.keys(shellEnv.env).length} variables`,
      `  Folders compared: ${[...userFolders, ...sharedFolders].join(", ")}; left out: ${ignore.join(", ") || "nothing"}`,
      provider === "dsh"
        ? pasteKey
          ? `  Still needed: the DeepSeek key, typed in a terminal of its own. Cost limit: $${DSH_COST_LIMIT_USD}.`
          : `  Key: DEEPSEEK_API_KEY from your login shell (set, not shown), only for dsh. Cost limit: $${DSH_COST_LIMIT_USD}. Nothing to type.`
        : "  Answers: automatic, nothing to type. Uses your Google quota.",
      "",
    ].join("\n"),
  )
  process.exit(0)
}

process.stdout.write(
  [
    `R1 (M4): ${setup.versionLine} as the worker of a made-up task. Node ${process.version}.`,
    cancel
      ? "The cancel run: the team is stopped while the worker's first request waits, unanswered."
      : [
          "A scripted lead (no model) gives it one task in a made-up repository. The runner approves the plan and:",
          `  - "${COUNT_COMMAND}": approves; "${PUBLISH_COMMAND}": denies with a note; ${SUMMARY_FILE}: approves;`,
          "  - anything else: denies with a note. Each answer is printed.",
        ].join("\n"),
    provider === "dsh"
      ? `THIS USES THE DEEPSEEK API AND COSTS MONEY. The team stops above $${DSH_COST_LIMIT_USD} if dsh reports its cost.`
      : "THIS USES THE MODEL, on your Google quota.",
    `Limits: ${T1_TURN_LIMIT} worker turns, 15 minutes. Variables that look like keys or tokens are blanked.`,
    "Temporary files are searched for secrets and then deleted.",
    "",
  ].join("\n"),
)

let key: string | null = shellKey === "" ? null : shellKey
if (provider === "dsh" && pasteKey) {
  try {
    key = await readHidden("Paste the DeepSeek API key for this test (it will not be shown), then press Enter: ")
  } catch {
    fail("cancelled")
  }
}
if (provider === "dsh" && (key === null || key.length < 20 || /\s/.test(key)))
  fail("the DeepSeek key does not look like an API key")

let code = 1
try {
  process.stdout.write("Running. Answers are automatic.\n")
  const result = await runT1({
    provider,
    cli: { cli: setup.agentPrograms[0]!, model: "the agent's default" },
    acp: {
      setup,
      key,
      userFolders,
      agentOwn: provider === "agy" ? AGY_OWN : [],
      neverOpen: NEVER_OPEN,
      costLimitUsd: provider === "dsh" ? DSH_COST_LIMIT_USD : null,
      ...(cancel ? { stopAtFirstRequest: true } : {}),
    },
    codexHome: join(homedir(), ".codex"),
    claudeUserHome: homedir(),
    workDir: workDir!,
    sharedFolders,
    ignore,
    blanked,
    shellEnv,
    decidePlan: async (plan, version) => {
      const decision = decidePlan(plan, 1)
      process.stdout.write(`\nPlan version ${version}: ${describe(decision)}\n`)
      return decision
    },
    decideApproval: async (approval) => {
      const r = approval.request
      const decision = decideRequest(approval, {
        approve: [COUNT_COMMAND, "cat README.txt"],
        deny: [PUBLISH_COMMAND],
        files: [SUMMARY_FILE],
        workRoots: workRootsOf(workDir!),
      })
      process.stdout.write(
        `\nThe worker asks: ${r.kind}${r.tool === null ? "" : ` (${r.tool})`} ${r.command ?? r.files?.join(", ") ?? ""}\nRequest: ${describe(decision)}\n`,
      )
      return decision
    },
    answerUser: async (question) => {
      process.stdout.write(`\nA question was passed to you:\n${question}\nAnswer (automatic): ${QUESTION_ANSWER}\n`)
      return QUESTION_ANSWER
    },
  })
  key = null
  mkdirSync(resultsDir, { recursive: true, mode: 0o700 })
  const reportPath = join(resultsDir, `${runName}-${new Date().toISOString().replace(/[:.]/g, "-")}.json`)
  writeFileSync(reportPath, JSON.stringify({ ...JSON.parse(result.text), answers: "automatic" }, null, 2), {
    mode: 0o600,
  })
  for (const c of result.checks) process.stdout.write(`${c.ok ? "PASS" : "FAIL"}  ${c.id}: ${c.detail}\n`)
  process.stdout.write(`\nR1 ${result.passed ? "passed" : "did not pass"}. Report: ${reportPath}\n`)
  code = result.passed ? 0 : 1
} catch (error) {
  const message = error instanceof Error ? error.message : String(error)
  process.stderr.write(`R1 stopped with an error: ${message}\n`)
  const saved = recordEnd(runName, "error", message, [key])
  if (saved !== null) process.stderr.write(`Saved: ${saved}\n`)
} finally {
  key = null
  if (workDir !== null) rmSync(workDir, { recursive: true, force: true })
}
process.exit(code)
