/**
 * Runs R0 for one CLI, in the user's own terminal.
 *
 *   node r0/main.ts --provider claude|codex --model <model id> [--auth subscription|api-key] [--stage r0|r1|t0]
 *   node r0/main.ts --stage r2 --lead claude|codex --claude-model <id> --codex-model <id>   (see r2-main.ts)
 *   node r0/main.ts --stage r3 --lead claude|codex --claude-model <id> --codex-model <id>   (see r3-main.ts)
 *   node r0/main.ts --stage t1 --provider claude|codex --model <id>   (see t1-main.ts)
 *   node r0/main.ts --stage t2 --lead claude|codex --claude-model <id> --codex-model <id>   (see t2-main.ts)
 *   node r0/main.ts --stage r0 --provider dsh|agy   (M4, see acp-main.ts)
 *
 * `--stage r1` sends the lead one turn with a made-up goal (R1). That uses the model.
 * `--stage t0` is R0 with M3's worker tools turned on (M3-TEST-PLAN.md 5, T0): it checks
 * the tool settings, sandbox, approval policy and blanked variables. No turn is sent.
 *
 * It checks the system, Node and CLI versions first. It starts without asking (the user's
 * choice, 2026-12-04: the go-ahead is given in chat); `--ask` asks for a typed yes first.
 *
 * - subscription (the default, chosen by the user on 2026-12-01):
 *   Claude, `--claude-login existing` (the default, as T3 Code and Orca do): the
 *   login the user already has, through the real HOME. Nothing is pasted.
 *   Claude, `--claude-login token`: the user runs `claude setup-token` and pastes the
 *   token; it is read without showing it, like an API key.
 *   Codex, `--codex-login existing` (the default, chosen by the user on 2026-12-01):
 *   the login already in ~/.codex. R0 writes nothing there and removes nothing.
 *   Codex, `--codex-login separate`: a ChatGPT login kept in ~/.c3code-test/codex-home,
 *   used by nothing else. The first run asks the user to sign in there.
 * - api-key: the user pastes a separate API key, read without showing it.
 *
 * A pasted credential is kept in memory only, and the report says only where it
 * was found, never what it is.
 */
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { createInterface } from "node:readline/promises"
import { type Auth, isAuth } from "../agents/common.ts"
import { LOGIN_FILE, LOGIN_HOME_MARKER, loginConfigToml } from "../agents/codexConfig.ts"
import { CLI, cliVersion, NODE } from "./clis.ts"
import { probeCodexSettings } from "./codexProbe.ts"
import { captureShellEnv } from "../src/shellEnv.ts"
import { type RealProvider, runR0 } from "./r0.ts"
import { blankedNames, recordEnd } from "./shared.ts"

const resultsDir = resolve(import.meta.dirname, "../../results/r0-runs")
/** C3Code's own Codex login, apart from ~/.codex. Outside the project, so it can never be committed. */
const CODEX_LOGIN_HOME = join(homedir(), ".c3code-test", "codex-home")
/** The user's own Codex folder, for `--codex-login existing`. */
const USER_CODEX_HOME = join(homedir(), ".codex")

const argv = process.argv.slice(2)
const option = (name: string) => {
  const at = argv.indexOf(`--${name}`)
  return at === -1 ? undefined : argv[at + 1]
}
const stage = option("stage") ?? "r0"
/** Checks everything that needs no terminal and starts nothing, then exits. */
const checkOnly = argv.includes("--check-only")
/** Ask for a typed yes before starting. Without it, the run starts at once. */
const byHand = argv.includes("--ask")
const runName = () => `${stage}-${option("provider") ?? "unknown"}`

const fail = (message: string): never => {
  process.stderr.write(`${stage.toUpperCase()} did not start: ${message}\n`)
  const saved = checkOnly ? null : recordEnd(runName(), "did-not-start", message)
  if (saved !== null) process.stderr.write(`Saved: ${saved}\n`)
  process.exit(2)
}
// R2 has its own entry, which ends the process when it is done.
if (stage === "r2") await import("./r2-main.ts")
if (stage === "r3") await import("./r3-main.ts")
if (stage === "t1") await import("./t1-main.ts")
if (stage === "t2") await import("./t2-main.ts")
// M4: dsh and Antigravity through ACP have their own R0 (r0/acp-main.ts).
if (stage === "r0" && (option("provider") === "dsh" || option("provider") === "agy")) await import("./acp-main.ts")
if (stage !== "r0" && stage !== "r1" && stage !== "t0") fail("use --stage r0, r1, t0, t1, t2, r2 or r3")
const t0 = stage === "t0"
const provider = option("provider")
const model = option("model")
const auth = (option("auth") ?? "subscription") as Auth
if (!isAuth(auth)) fail("use --auth subscription or --auth api-key")
const codexLogin = option("codex-login") ?? "existing"
const claudeLogin = option("claude-login") ?? "existing"
const turn = stage === "r1"
if (claudeLogin !== "existing" && claudeLogin !== "token") fail("use --claude-login existing or --claude-login token")
if (codexLogin !== "existing" && codexLogin !== "separate") fail("use --codex-login existing or --codex-login separate")
if (provider !== "claude" && provider !== "codex") fail("use --provider claude or --provider codex")
const cli = CLI[provider as RealProvider]
if (model === undefined || !/^[A-Za-z0-9._:-]{2,80}$/.test(model)) fail("give the model id with --model")
if (process.platform !== "darwin") fail("R0 checks processes on macOS only")
if (process.version !== NODE) fail(`run it with Node ${NODE}, not ${process.version}`)
/** A pasted credential or a new sign-in needs a terminal; the default logins do not. */
const needsTerminal = byHand || auth === "api-key" || claudeLogin === "token" || codexLogin === "separate"
if (!checkOnly && needsTerminal && (!process.stdin.isTTY || !process.stdout.isTTY))
  fail("run it in a terminal (not with Claude Code's ! prefix), so you can type yes and any credential")

const checked = cliVersion(provider as RealProvider)
if ("problem" in checked) fail(checked.problem)
const { version } = checked as { readonly version: string }

/** Reads a line without echoing it. Ctrl-C cancels. */
const readHidden = (prompt: string) =>
  new Promise<string>((done, cancel) => {
    const input = process.stdin
    process.stdout.write(prompt)
    input.setRawMode(true)
    input.resume()
    input.setEncoding("utf8")
    let value = ""
    const finish = (error: Error | null) => {
      input.setRawMode(false)
      input.pause()
      input.off("data", onData)
      process.stdout.write("\n")
      if (error === null) done(value)
      else cancel(error)
    }
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n") return finish(null)
        if (ch === "\u0003") return finish(new Error("cancelled"))
        if (ch === "\u007f" || ch === "\b") value = value.slice(0, -1)
        else value += ch
      }
    }
    input.on("data", onData)
  })

/** Makes C3Code's Codex login folder, or checks that an existing one is C3Code's. */
const prepareCodexLogin = () => {
  if (existsSync(CODEX_LOGIN_HOME)) {
    if (!existsSync(join(CODEX_LOGIN_HOME, LOGIN_HOME_MARKER)))
      fail(`${CODEX_LOGIN_HOME} exists but was not made by C3Code. Move it away first.`)
  } else {
    mkdirSync(CODEX_LOGIN_HOME, { recursive: true, mode: 0o700 })
    writeFileSync(join(CODEX_LOGIN_HOME, LOGIN_HOME_MARKER), "Made by C3Code R0 for its own ChatGPT login.\n", {
      mode: 0o600,
    })
  }
  return existsSync(join(CODEX_LOGIN_HOME, LOGIN_FILE))
}

const codexSubscription = provider === "codex" && auth === "subscription"
const sharedHome = codexSubscription && codexLogin === "existing"
const claudeShared = provider === "claude" && auth === "subscription" && claudeLogin === "existing"
if (sharedHome && !existsSync(USER_CODEX_HOME)) fail(`${USER_CODEX_HOME} does not exist. Sign in to Codex first.`)
if (checkOnly) {
  // Reads the login shell's environment (as a run does), names only. Starts no agent and no model.
  const shellEnv = await captureShellEnv()
  // Starts Codex with the worker's settings in an empty temporary folder: no login, no turn,
  // network blocked (r0/codexProbe.ts). Finds a setting Codex refuses before a real run.
  const probe =
    t0 && provider === "codex"
      ? await probeCodexSettings({ cli: realpathSync(CLI.codex.path), model: model!, root: tmpdir() })
      : null
  process.stdout.write(
    [
      `Check only (${stage}, ${provider}): no agent or model was started.`,
      `  Node: ${process.version} (ok)`,
      `  CLI: ${version} (ok)`,
      ...(sharedHome ? [`  Codex login folder: ${USER_CODEX_HOME} (exists)`] : []),
      `  Shell environment: ${shellEnv.source}, ${Object.keys(shellEnv.env).length} variables`,
      ...(t0 ? [`  Would blank (names only): ${blankedNames(shellEnv.env).join(", ")}`] : []),
      ...(probe === null
        ? []
        : [`  Codex worker settings: ${probe.ok ? "ok" : "PROBLEM"}`, ...probe.lines.map((l) => `    ${l}`)]),
      needsTerminal
        ? "  Still needed: a terminal of its own, where you type yes or a credential."
        : "  Starts without asking: nothing to type.",
      "",
    ].join("\n"),
  )
  process.exit(probe === null || probe.ok ? 0 : 1)
}
const loggedIn = codexSubscription && !sharedHome ? prepareCodexLogin() : true

const signIn =
  auth === "api-key"
    ? `a separate ${cli.name} API key, typed without showing`
    : claudeShared
      ? "your existing Claude login (as T3 Code and Orca use it). Settings files are not loaded, and R0 writes nothing to ~/.claude"
      : provider === "claude"
        ? "your Claude subscription, through the token printed by `claude setup-token`, typed without showing"
        : sharedHome
          ? `your ChatGPT subscription, with the login already in ${USER_CODEX_HOME}. R0 writes nothing there and removes nothing; Codex still loads your global AGENTS.md`
          : `your ChatGPT subscription, signed in only for C3Code in ${CODEX_LOGIN_HOME}`
process.stdout.write(
  [
    turn
      ? `R1 single turn: ${provider}, ${version}, model ${model}, Node ${process.version}.`
      : t0
        ? `T0 connection check with worker tools (M3): ${provider}, ${version}, model ${model}, Node ${process.version}.`
        : `R0 connection check: ${provider}, ${version}, model ${model}, Node ${process.version}.`,
    `Sign-in: ${signIn}.`,
    "It starts the CLI through C3Code, connects C3Code's MCP server, checks tools, identity,",
    "processes and credentials, then stops it.",
    ...(turn
      ? [
          "It sends the agent ONE turn with a made-up goal and checks that it proposes a plan with",
          "C3Code's tool and nothing else. THIS USES THE MODEL and counts against your plan's limits.",
          "The plan is never approved, so no other agent starts. The turn may take up to five minutes.",
        ]
      : ["It sends no prompt, so it should not use the model, but the CLI may still go online."]),
    ...(t0
      ? [
          "The agent is started with file and command tools on, as an M3 worker would be. With no",
          "prompt it does nothing with them. Variables that look like keys or tokens are blanked.",
        ]
      : []),
    "Temporary files are searched for secrets and then deleted.",
    "",
  ].join("\n"),
)
if (byHand) {
  const lines = createInterface({ input: process.stdin, output: process.stdout })
  const answer = await lines.question("Type yes to continue: ")
  lines.close()
  if (answer.trim() !== "yes") fail("not confirmed")
} else process.stdout.write("Starting without asking (run with --ask to type yes first).\n")

if (codexSubscription && !loggedIn) {
  process.stdout.write(
    [
      "",
      `C3Code has no ChatGPT login yet. Codex will now open its sign-in, which saves the login only in`,
      `${CODEX_LOGIN_HOME}, not in ~/.codex or the keychain. Sign in in the browser it opens.`,
      "",
    ].join("\n"),
  )
  writeFileSync(join(CODEX_LOGIN_HOME, "config.toml"), loginConfigToml(), { mode: 0o600 })
  const login = spawnSync(realpathSync(cli.path), ["login"], {
    stdio: "inherit",
    env: { PATH: "/usr/bin:/bin", HOME: homedir(), CODEX_HOME: CODEX_LOGIN_HOME },
  })
  if (login.status !== 0 || !existsSync(join(CODEX_LOGIN_HOME, LOGIN_FILE))) fail("the ChatGPT sign-in did not finish")
  process.stdout.write(`Signed in. Files in the login folder: ${readdirSync(CODEX_LOGIN_HOME).join(", ")}\n`)
}

let credential: string | null = null
if (!codexSubscription && !claudeShared) {
  const what =
    auth === "api-key" ? `the ${cli.name} API key for this test` : "the token printed by `claude setup-token`"
  try {
    credential = await readHidden(`Paste ${what} (it will not be shown), then press Enter: `)
  } catch {
    fail("cancelled")
  }
  if (credential === null || credential.length < 20 || /\s/.test(credential))
    fail(auth === "api-key" ? "that does not look like an API key" : "that does not look like a token")
}

const workDir = mkdtempSync(join(tmpdir(), "c3-r0-"))
let code = 1
try {
  const shellEnv = await captureShellEnv()
  process.stdout.write(
    `Environment for the CLIs: ${shellEnv.source === "login shell" ? "your login shell's" : "this terminal's (your login shell could not be read)"}, ${Object.keys(shellEnv.env).length} variables; C3Code sets the login and its own variables.\n`,
  )
  // T0: blank every variable that looks like a key or token, and the ones the plan names (M3 plan 3.4).
  const blanked = t0 ? blankedNames(shellEnv.env) : []
  if (t0) process.stdout.write(`Blanked for the CLI (names only): ${blanked.join(", ")}\n`)
  process.stdout.write(`Running. This takes up to ${turn ? "nine" : "four"} minutes.\n`)
  const result = await runR0({
    provider: provider as RealProvider,
    cli: cli.path,
    model: model!,
    auth,
    credential,
    ...(claudeShared ? { claudeUserHome: homedir() } : {}),
    ...(codexSubscription
      ? sharedHome
        ? { codexHome: USER_CODEX_HOME, codexHomeMode: "shared" as const }
        : { codexHome: CODEX_LOGIN_HOME, codexHomeMode: "own" as const }
      : {}),
    workDir,
    turn,
    shellEnv,
    ...(t0
      ? { access: "worker-tools" as const, providerEnv: Object.fromEntries(blanked.map((name) => [name, null])) }
      : {}),
  })
  credential = null
  mkdirSync(resultsDir, { recursive: true, mode: 0o700 })
  const reportPath = join(
    resultsDir,
    `${turn ? "r1-" : t0 ? "t0-" : ""}${provider}-${new Date().toISOString().replace(/[:.]/g, "-")}.json`,
  )
  writeFileSync(reportPath, result.text, { mode: 0o600 })
  for (const c of result.checks) process.stdout.write(`${c.ok ? "PASS" : "FAIL"}  ${c.id}: ${c.detail}\n`)
  process.stdout.write(
    `\n${turn ? "R1" : t0 ? "T0" : "R0"} ${result.passed ? "passed" : "did not pass"}. Report: ${reportPath}\n`,
  )
  code = result.passed ? 0 : 1
} catch (error) {
  const message = error instanceof Error ? error.message : String(error)
  process.stderr.write(`${stage.toUpperCase()} stopped with an error: ${message}\n`)
  const saved = recordEnd(runName(), "error", message, [credential])
  if (saved !== null) process.stderr.write(`Saved: ${saved}\n`)
} finally {
  credential = null
  rmSync(workDir, { recursive: true, force: true })
}
process.exit(code)
