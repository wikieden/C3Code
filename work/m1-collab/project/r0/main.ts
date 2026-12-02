/**
 * Runs R0 for one CLI, in the user's own terminal.
 *
 *   node r0/main.ts --provider claude|codex --model <model id> [--auth subscription|api-key]
 *
 * It checks the system, Node and CLI versions first and asks the user to confirm.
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
import { execFileSync, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { createInterface } from "node:readline/promises"
import { type Auth, isAuth } from "../agents/common.ts"
import { LOGIN_FILE, LOGIN_HOME_MARKER, loginConfigToml } from "../agents/codexConfig.ts"
import { type RealProvider, runR0 } from "./r0.ts"

const CLI: Readonly<Record<RealProvider, { readonly path: string; readonly version: RegExp; readonly name: string }>> =
  {
    claude: { path: join(homedir(), ".local/bin/claude"), version: /^2\.1\.333 \(Claude Code\)$/, name: "Anthropic" },
    codex: {
      path: join(homedir(), ".codex/packages/standalone/current/bin/codex"),
      // 0.173.0 since 2026-12-01: its schema changes nothing C3Code reads (results/CODEX-SCHEMA-CHECK.md 7).
      version: /^codex-cli 0\.173\.0$/,
      name: "OpenAI",
    },
  }
const NODE = "v26.13.1"
const resultsDir = resolve(import.meta.dirname, "../../results/r0-runs")
/** C3Code's own Codex login, apart from ~/.codex. Outside the project, so it can never be committed. */
const CODEX_LOGIN_HOME = join(homedir(), ".c3code-test", "codex-home")
/** The user's own Codex folder, for `--codex-login existing`. */
const USER_CODEX_HOME = join(homedir(), ".codex")

const fail = (message: string): never => {
  process.stderr.write(`R0 did not start: ${message}\n`)
  process.exit(2)
}

const argv = process.argv.slice(2)
const option = (name: string) => {
  const at = argv.indexOf(`--${name}`)
  return at === -1 ? undefined : argv[at + 1]
}
const provider = option("provider")
const model = option("model")
const auth = (option("auth") ?? "subscription") as Auth
if (!isAuth(auth)) fail("use --auth subscription or --auth api-key")
const codexLogin = option("codex-login") ?? "existing"
const claudeLogin = option("claude-login") ?? "existing"
if (claudeLogin !== "existing" && claudeLogin !== "token") fail("use --claude-login existing or --claude-login token")
if (codexLogin !== "existing" && codexLogin !== "separate") fail("use --codex-login existing or --codex-login separate")
if (provider !== "claude" && provider !== "codex") fail("use --provider claude or --provider codex")
const cli = CLI[provider as RealProvider]
if (model === undefined || !/^[A-Za-z0-9._:-]{2,80}$/.test(model)) fail("give the model id with --model")
if (process.platform !== "darwin") fail("R0 checks processes on macOS only")
if (process.version !== NODE) fail(`run it with Node ${NODE}, not ${process.version}`)
if (!process.stdin.isTTY || !process.stdout.isTTY)
  fail("run it in a terminal, so a credential can be typed without showing")

let version = ""
try {
  // A version command only. It does not start an agent.
  version = execFileSync(realpathSync(cli.path), ["--version"], {
    encoding: "utf8",
    timeout: 20_000,
    env: { PATH: "/usr/bin:/bin" },
  }).trim()
} catch {
  fail(`could not run ${cli.path} --version`)
}
if (!cli.version.test(version)) fail(`expected the tested version, found "${version}". The plan must be updated first.`)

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
const loggedIn = codexSubscription && !sharedHome ? prepareCodexLogin() : true

const lines = createInterface({ input: process.stdin, output: process.stdout })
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
    `R0 connection check: ${provider}, ${version}, model ${model}, Node ${process.version}.`,
    `Sign-in: ${signIn}.`,
    "It starts the CLI through C3Code, connects C3Code's MCP server, checks tools, identity,",
    "processes and credentials, then stops it. It sends no prompt, so it should not use the model,",
    "but the CLI may still go online. Temporary files are searched for secrets and then deleted.",
    "",
  ].join("\n"),
)
const answer = await lines.question("Type yes to continue: ")
lines.close()
if (answer.trim() !== "yes") fail("not confirmed")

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
  process.stdout.write("Running. This takes up to two minutes.\n")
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
  })
  credential = null
  mkdirSync(resultsDir, { recursive: true, mode: 0o700 })
  const reportPath = join(resultsDir, `${provider}-${new Date().toISOString().replace(/[:.]/g, "-")}.json`)
  writeFileSync(reportPath, result.text, { mode: 0o600 })
  for (const c of result.checks) process.stdout.write(`${c.ok ? "PASS" : "FAIL"}  ${c.id}: ${c.detail}\n`)
  process.stdout.write(`\nR0 ${result.passed ? "passed" : "did not pass"}. Report: ${reportPath}\n`)
  code = result.passed ? 0 : 1
} catch (error) {
  process.stderr.write(`R0 stopped with an error: ${error instanceof Error ? error.message : String(error)}\n`)
} finally {
  credential = null
  rmSync(workDir, { recursive: true, force: true })
}
process.exit(code)
