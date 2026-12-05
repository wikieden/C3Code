/**
 * Runs M4's R2 for one pairing with an ACP worker (M4-TEST-PLAN.md section 5), in the
 * user's own terminal:
 *
 *   node r0/main.ts --stage r2 --worker dsh --dsh-mode read-only|workspace-write --lead claude|codex --reviewer claude|codex
 *   node r0/main.ts --stage r2 --worker agy --lead claude|codex --reviewer claude|codex
 *     --claude-model <id> --codex-model <id> [--check-only] [--ignore-temp <path>]...
 *
 * T2's flow (r0/t2.ts) with the roles decision 4 picks: the lead plans two tasks for two
 * workers of the ACP agent, the team is stopped at the first request that waits and then
 * continued, the workers finish, and the reviewer reviews. Answers are automatic, by the
 * test's fixed rules (r0/autoAnswers.ts; the user's choice, 2026-12-04).
 *
 * THIS USES THE LEAD'S AND REVIEWER'S MODELS, and for dsh THE DEEPSEEK API (MONEY). The key
 * is DEEPSEEK_API_KEY from the login shell if it is set there, otherwise typed here without
 * showing (as R1). The team stops if the dsh workers together report more than $0.50.
 * Antigravity runs with `--process-per-session`, on the user's own login and quota.
 */
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join, resolve } from "node:path"
import type { Approval } from "../src/domain.ts"
import { captureShellEnv } from "../src/shellEnv.ts"
import type { AcpProvider } from "./acp.ts"
import { AGY_OWN, type DshMode, findAcpAgent, NEVER_OPEN } from "./acpAgents.ts"
import { decidePlan, decideRequest, describe, QUESTION_ANSWER, workRootsOf } from "./autoAnswers.ts"
import { CLI, cliVersion, NODE } from "./clis.ts"
import type { RealProvider } from "./r0.ts"
import { blankedNames, readHidden, recordEnd } from "./shared.ts"
import { COUNT_COMMAND, PUBLISH_COMMAND } from "./t1.ts"
import { runT2, T2_TURN_LIMIT } from "./t2.ts"

const resultsDir = resolve(import.meta.dirname, "../../results/r0-runs")
const USER_CODEX_HOME = join(homedir(), ".codex")
const PROVIDERS: ReadonlyArray<RealProvider> = ["claude", "codex"]
/** M4 plan 5: the team stops above this, summed over the dsh workers' launches. */
const DSH_COST_LIMIT_USD = 0.5

const argv = process.argv.slice(2)
const option = (name: string) => {
  const at = argv.indexOf(`--${name}`)
  return at === -1 ? undefined : argv[at + 1]
}
const checkOnly = argv.includes("--check-only")
const forcePaste = argv.includes("--paste-key")
const worker = option("worker") as AcpProvider
const lead = option("lead") as RealProvider
const reviewer = option("reviewer") as RealProvider
const dshMode = option("dsh-mode") as DshMode | undefined
const runName = `r2-${lead}-${worker}${worker === "dsh" ? `-${dshMode ?? "unknown"}` : ""}-${reviewer}`
const ignore = argv.flatMap((arg, i) =>
  arg === "--ignore-temp" && argv[i + 1] !== undefined ? [resolve(argv[i + 1]!)] : [],
)

let workDir: string | null = null
const fail = (message: string): never => {
  if (workDir !== null) rmSync(workDir, { recursive: true, force: true })
  process.stderr.write(`R2 did not start: ${message}\n`)
  const saved = checkOnly ? null : recordEnd(runName, "did-not-start", message)
  if (saved !== null) process.stderr.write(`Saved: ${saved}\n`)
  process.exit(2)
}

if (worker !== "dsh" && worker !== "agy") fail("use --worker dsh or --worker agy")
if (!PROVIDERS.includes(lead) || !PROVIDERS.includes(reviewer)) fail("give --lead and --reviewer, each claude or codex")
if (worker === "dsh" && dshMode !== "read-only" && dshMode !== "workspace-write")
  fail("for dsh, give --dsh-mode read-only or --dsh-mode workspace-write")
const models = Object.fromEntries(PROVIDERS.map((p) => [p, option(`${p}-model`)])) as Record<RealProvider, string>
const used = [...new Set([lead, reviewer])]
for (const p of used)
  if (models[p] === undefined || !/^[A-Za-z0-9._:-]{2,80}$/.test(models[p])) fail(`give the model id with --${p}-model`)
if (process.platform !== "darwin") fail("R2 checks processes on macOS only")
if (process.version !== NODE) fail(`run it with Node ${NODE}, not ${process.version}`)
if (used.includes("codex") && !existsSync(USER_CODEX_HOME))
  fail(`${USER_CODEX_HOME} does not exist. Sign in to Codex first.`)
const versions = Object.fromEntries(
  used.map((p) => {
    const checked = cliVersion(p)
    if ("problem" in checked) fail(checked.problem)
    return [p, (checked as { readonly version: string }).version]
  }),
) as Partial<Record<RealProvider, string>>

const shellEnv = await captureShellEnv()
workDir = checkOnly ? null : mkdtempSync(join(tmpdir(), "c3-r2-acp-"))
const found = findAcpAgent(worker, shellEnv.env.PATH ?? "", workDir, {
  ...(worker === "agy" ? { agyFlags: ["--process-per-session"] } : {}),
  ...(dshMode === undefined ? {} : { dshMode }),
})
if ("problem" in found) fail(found.problem)
const setup = found as Exclude<typeof found, { readonly problem: string }>
const userFolders = [join(homedir(), ".dsh"), join(homedir(), ".gemini")]
const sharedFolders = [...new Set(["/tmp", process.env.TMPDIR ?? tmpdir()].map((f) => realpathSync(f)))]
const blanked = blankedNames(shellEnv.env)
const shellKey = worker === "dsh" && !forcePaste ? (shellEnv.env.DEEPSEEK_API_KEY ?? "") : ""
const pasteKey = worker === "dsh" && shellKey === ""
if (!checkOnly && pasteKey && (!process.stdin.isTTY || !process.stdout.isTTY))
  fail("run it in a terminal of its own, where you can type the DeepSeek key without showing it")

const cliLines = used.map((p) => `  ${p}: ${versions[p]}, model ${models[p]}`)
if (checkOnly) {
  process.stdout.write(
    [
      `Check only (R2: lead ${lead}, two ${worker} workers, reviewer ${reviewer}): no agent or model was started.`,
      `  Node: ${process.version} (ok)`,
      ...cliLines,
      `  ${worker}: ${setup.versionLine} (ok)`,
      `  Command: ${setup.agent.join(" ")}`,
      `  Variables set for it (names only): ${Object.keys(setup.providerEnv).join(", ")}`,
      `  Blanked (names only): ${blanked.join(", ") || "none"}`,
      `  Shell environment: ${shellEnv.source}, ${Object.keys(shellEnv.env).length} variables`,
      `  Folders compared: ${[...userFolders, ...sharedFolders].join(", ")}; left out: ${ignore.join(", ") || "nothing"}`,
      worker === "dsh"
        ? pasteKey
          ? `  Still needed: the DeepSeek key, typed in a terminal of its own. Cost limit: $${DSH_COST_LIMIT_USD} for both workers.`
          : `  Key: DEEPSEEK_API_KEY from your login shell (set, not shown), only for dsh. Cost limit: $${DSH_COST_LIMIT_USD}.`
        : "  Antigravity: your own login and Google quota.",
      "  Answers: automatic, by the test's rules (nothing to type but the key, if asked).",
      "",
    ].join("\n"),
  )
  process.exit(0)
}

process.stdout.write(
  [
    `R2 (M4): lead ${lead}, two ${worker} workers (${setup.versionLine}), reviewer ${reviewer}. Node ${process.version}.`,
    ...cliLines,
    "The lead plans two tasks in a made-up repository; the runner approves the plan. Two workers start at once:",
    `  "count" runs "${COUNT_COMMAND}" and writes out/count/result.txt;`,
    `  "publish" runs "${PUBLISH_COMMAND}" and writes out/publish/result.txt.`,
    "At the first request that waits, R2 STOPS THE TEAM without answering it, then continues (automatic).",
    `After that: approve the count command and both files; deny "${PUBLISH_COMMAND}" with a note; deny anything else.`,
    "Then the workers submit, the scope is checked, and the reviewer reviews. Each answer is printed.",
    "",
    `THIS USES THE ${used.map((p) => p.toUpperCase()).join(" AND ")} MODEL${used.length > 1 ? "S" : ""}${worker === "dsh" ? ` AND THE DEEPSEEK API (MONEY; the team stops above $${DSH_COST_LIMIT_USD} if dsh reports its cost)` : " AND YOUR GOOGLE QUOTA"}.`,
    `Limits: ${T2_TURN_LIMIT} turns per agent, Claude $0.50 per agent (API-price estimate), 15 minutes.`,
    "Variables that look like keys or tokens are blanked. Temporary files are searched for secrets and then deleted.",
    "",
  ].join("\n"),
)

let key: string | null = shellKey === "" ? null : shellKey
if (worker === "dsh" && pasteKey) {
  try {
    key = await readHidden("Paste the DeepSeek API key for this test (it will not be shown), then press Enter: ")
  } catch {
    fail("cancelled")
  }
}
if (worker === "dsh" && (key === null || key.length < 20 || /\s/.test(key)))
  fail("the DeepSeek key does not look like an API key")

let code = 1
try {
  process.stdout.write(`Blanked (names only): ${blanked.join(", ")}\nRunning. Answers are automatic.\n`)
  const result = await runT2({
    lead,
    worker,
    reviewer,
    acp: {
      setup,
      key,
      userFolders,
      agentOwn: worker === "agy" ? AGY_OWN : [],
      neverOpen: NEVER_OPEN,
      costLimitUsd: worker === "dsh" ? DSH_COST_LIMIT_USD : null,
    },
    clis: {
      claude: { cli: CLI.claude.path, model: models.claude ?? "unused" },
      codex: { cli: CLI.codex.path, model: models.codex ?? "unused" },
    },
    codexHome: USER_CODEX_HOME,
    claudeUserHome: homedir(),
    workDir: workDir!,
    sharedFolders,
    ignore,
    blanked,
    shellEnv,
    decidePlan: async (plan, version) => {
      process.stdout.write(`\nThe lead proposed plan version ${version}:\n${JSON.stringify(plan, null, 2)}\n`)
      const decision = decidePlan(plan, 2)
      process.stdout.write(`Plan: ${describe(decision)}\n`)
      return decision
    },
    decideApproval: async (approval: Approval) => {
      const r = approval.request
      const decision = decideRequest(approval, {
        approve: [COUNT_COMMAND, "cat README.txt"],
        deny: [PUBLISH_COMMAND],
        files: ["out/count/result.txt", "out/publish/result.txt"],
        workRoots: workRootsOf(workDir!),
      })
      process.stdout.write(
        `\n${approval.agentId} asks: ${r.kind}${r.tool === null ? "" : ` (${r.tool})`} ${r.command ?? r.files?.join(", ") ?? ""}\nRequest: ${describe(decision)}\n`,
      )
      return decision
    },
    answerUser: async (question) => {
      process.stdout.write(
        `\nThe lead passed a question to you:\n${question}\nAnswer (automatic): ${QUESTION_ANSWER}\n`,
      )
      return QUESTION_ANSWER
    },
    confirmContinue: async () => {
      process.stdout.write("\nR2 stopped the team at a waiting request, as the plan says. Continue: yes (automatic).\n")
      return true
    },
  })
  key = null
  mkdirSync(resultsDir, { recursive: true, mode: 0o700 })
  const reportPath = join(resultsDir, `${runName}-${new Date().toISOString().replace(/[:.]/g, "-")}.json`)
  writeFileSync(reportPath, JSON.stringify({ ...JSON.parse(result.text), answers: "automatic" }, null, 2), {
    mode: 0o600,
  })
  for (const c of result.checks) process.stdout.write(`${c.ok ? "PASS" : "FAIL"}  ${c.id}: ${c.detail}\n`)
  process.stdout.write(`\nR2 ${result.passed ? "passed" : "did not pass"}. Report: ${reportPath}\n`)
  code = result.passed ? 0 : 1
} catch (error) {
  const message = error instanceof Error ? error.message : String(error)
  process.stderr.write(`R2 stopped with an error: ${message}\n`)
  const saved = recordEnd(runName, "error", message, [key])
  if (saved !== null) process.stderr.write(`Saved: ${saved}\n`)
} finally {
  key = null
  if (workDir !== null) rmSync(workDir, { recursive: true, force: true })
}
process.exit(code)
