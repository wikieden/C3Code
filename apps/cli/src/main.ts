/**
 * The C3Code command line for the user (the `c3code` command inside agent terminals is another one:
 * the server writes it, apps/server/src/infra/calls/script.ts):
 *
 *   pnpm c3code init --repo <path> [--claude-model <id>] [--codex-model <id>] [--dir <folder>]
 *                    [--port <n>] [--claude-cli <path>] [--codex-cli <path>]
 *                    [--claude-auth api-key|subscription] [--force]
 *     (M8) finds Claude Code, Codex and dsh, checks their versions and writes <folder>/config.json
 *     (default ~/.c3code). See init.ts.
 *
 *   pnpm c3code hooks status|install|uninstall [claude|codex] [--dir <folder>] [--yes]
 *     (O4) shows, adds or removes C3Code's hook in the user's global Claude Code and Codex
 *     settings. It says what changes and asks first. See hooks.ts.
 *
 *   pnpm c3code open <config.json> [--team <id>]
 *     (M7 plan 3.1) opens the interface of a running server in the system browser. It reads the
 *     launch credential from the server's data directory (a file only this user can read) and
 *     opens http://127.0.0.1:<port>/auth/launch#<credential>. The part after `#` is never sent to
 *     the server. The credential is never printed. Only 127.0.0.1 is used: `localhost` would get
 *     a separate cookie. --team opens the page at that team. The browser command is `open` on macOS and `xdg-open` elsewhere.
 *     C3CODE_BROWSER names another program (tests use it); it gets the address as its only argument.
 */
import { execFileSync, spawn } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { delimiter, join, resolve } from "node:path"
import {
  captureShellEnv,
  checkVersion,
  CLAUDE_HOOKS,
  CLI_PLACES,
  CODEX_HOOKS,
  findDsh,
  LAUNCH_CREDENTIAL_FILE,
  LAUNCH_PATH,
  makeGit,
  MIN_NODE,
  nodeSupported,
  SERVER_MAIN,
  TESTED_CLIS,
} from "@c3code/server/setup"
import { hooksCommand } from "./hooks.ts"
import { buildConfig, CLAUDE_AUTHS, CLAUDE_KEY_ENV, type ClaudeAuth, type Found } from "./init.ts"

const fail = (message: string): never => {
  console.error(message)
  process.exit(1)
}

const USAGE = [
  "usage: pnpm c3code init --repo <path> [--claude-model <id>] [--codex-model <id>] [--dir <folder>] [--port <n>]",
  "                        [--claude-cli <path>] [--codex-cli <path>] [--claude-auth api-key|subscription] [--force]",
  "       pnpm c3code hooks status|install|uninstall [claude|codex] [--dir <folder>] [--yes]",
  "       pnpm c3code open <config.json> [--team <id>]",
].join("\n")

const [command, ...rest] = process.argv.slice(2)

const option = (name: string) => {
  const at = rest.indexOf(`--${name}`)
  return at === -1 ? undefined : rest[at + 1]
}
const c3Home = () => resolve(option("dir") ?? join(homedir(), ".c3code"))

/** Looks for a CLI where its installer puts it, then on the login shell's PATH. */
const finder = (path: string) => {
  const home = homedir()
  const onPath = (name: string) =>
    path
      .split(delimiter)
      .filter((d) => d !== "")
      .map((d) => join(d, name))
      .find((p) => existsSync(p)) ?? null
  const find = (name: "claude" | "codex"): Found => {
    const given = option(`${name}-cli`)
    const at =
      given !== undefined ? resolve(given) : existsSync(CLI_PLACES(home)[name]) ? CLI_PLACES(home)[name] : onPath(name)
    if (at === null || !existsSync(at)) return { path: null, version: null }
    try {
      const version = execFileSync(realpathSync(at), ["--version"], {
        encoding: "utf8",
        timeout: 20_000,
        env: { PATH: path, HOME: home },
        stdio: ["ignore", "pipe", "ignore"],
      }).trim()
      return { path: at, version }
    } catch {
      return { path: at, version: null }
    }
  }
  return { onPath, find }
}

if (command === "hooks") {
  const [action, name] = rest
  if (action !== "status" && action !== "install" && action !== "uninstall") fail(USAGE)
  // The user's login shell says where the CLIs keep their settings (CLAUDE_CONFIG_DIR, CODEX_HOME).
  const { env } = await captureShellEnv()
  const { find } = finder(env.PATH ?? "")
  const all = [
    { name: "claude", definition: CLAUDE_HOOKS, version: () => find("claude").version },
    { name: "codex", definition: CODEX_HOOKS, version: () => find("codex").version },
  ]
  const wanted = name === undefined || name.startsWith("--") ? all : all.filter((c) => c.name === name)
  if (wanted.length === 0) fail(USAGE)
  process.exit(await hooksCommand(action, wanted, { dir: c3Home(), env, yes: rest.includes("--yes") }))
}

if (command === "init") {
  if (!nodeSupported(process.version)) fail(`C3Code needs Node ${MIN_NODE} or later, not ${process.version}.`)
  const repoArg = option("repo")
  if (repoArg === undefined) fail(USAGE)
  const repo = resolve(repoArg!)
  const home = homedir()
  const dir = c3Home()
  // Through C3Code's git runner, as every git call (M6 2.3).
  const git = makeGit({ workRoot: join(dir, "agents") })
  const tooOld = await checkVersion(git, repo)
  if (tooOld !== null) fail(tooOld)
  if ((await git.out(repo, ["rev-parse", "--is-inside-work-tree"]))?.trim() !== "true") {
    fail(`${repo} is not a Git repository.`)
  }
  const configPath = join(dir, "config.json")
  if (existsSync(configPath) && !rest.includes("--force")) {
    fail(`${configPath} already exists. Use --force to replace it.`)
  }
  const port = Number(option("port") ?? "5420")
  if (!Number.isInteger(port) || port < 1024 || port > 65535) fail("--port must be a number from 1024 to 65535.")
  const model = (name: string) => {
    const value = option(`${name}-model`)
    if (value !== undefined && !/^[A-Za-z0-9._:-]{2,80}$/.test(value)) fail(`--${name}-model is not a model id.`)
    return value ?? null
  }

  const claudeAuth = (option("claude-auth") ?? "api-key") as ClaudeAuth
  if (!CLAUDE_AUTHS.includes(claudeAuth)) fail("--claude-auth must be api-key or subscription.")

  // The user's login shell, as the agents will see it: its PATH finds the CLIs.
  const shell = await captureShellEnv()
  const path = shell.env.PATH ?? ""
  const { onPath, find } = finder(path)

  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const dsh = onPath("dsh") === null ? null : findDsh(path, dir)
  const result = buildConfig({
    dir,
    repo,
    port,
    home,
    codexHome: join(home, ".codex"),
    claude: { ...find("claude"), model: model("claude") },
    claudeAuth,
    codex: { ...find("codex"), model: model("codex") },
    dsh,
    tested: TESTED_CLIS,
  })
  console.log(`Node ${process.version}; the CLIs are looked for on your ${shell.source}'s PATH.`)
  for (const note of result.notes) console.log(`  ${note}`)
  if (dsh !== null && !("problem" in dsh) && (shell.env.DEEPSEEK_API_KEY ?? "") === "") {
    console.log("  DEEPSEEK_API_KEY is not set in your login shell: dsh will have no key until it is.")
  }
  const config = result.config as { providers?: { claude?: unknown } } | null
  if (config?.providers?.claude !== undefined && claudeAuth === "api-key" && (shell.env[CLAUDE_KEY_ENV] ?? "") === "") {
    console.log(
      `  ${CLAUDE_KEY_ENV} is not set in your login shell: Claude Code will not start until it is (or use --claude-auth subscription).`,
    )
  }
  if (result.config === null) fail(result.problems.map((p) => `  ${p}`).join("\n"))
  writeFileSync(configPath, `${JSON.stringify(result.config, null, 2)}\n`, { mode: 0o600 })
  console.log(`Wrote ${configPath}`)
  console.log(`Start C3Code:  node ${SERVER_MAIN} ${configPath}`)
  console.log(`Then open it:  pnpm c3code open ${configPath}`)
  process.exit(0)
}

const configPath = rest[0]
if (command !== "open" || configPath === undefined) fail(USAGE)
// O8: the page opens at this team instead of at a new task.
const team = rest[1] === "--team" ? rest[2] : undefined
if (rest.length > 1 && (team === undefined || rest.length > 3)) fail(USAGE)
const search = team === undefined ? "" : `?team=${encodeURIComponent(team)}`

const config = JSON.parse(readFileSync(configPath!, "utf8")) as { readonly port: number; readonly dataDir: string }
const base = `http://127.0.0.1:${config.port}`

// The launch page needs no session, so it tells whether this server is running.
const running = await fetch(`${base}${LAUNCH_PATH}`).then(
  (response) => response.ok,
  () => false,
)
if (!running) fail(`C3Code is not running at ${base}. Start the server first.`)

const file = join(config.dataDir, LAUNCH_CREDENTIAL_FILE)
if (!existsSync(file)) fail(`no launch credential in ${config.dataDir}`)
const credential = readFileSync(file, "utf8").trim()

const browser = process.env.C3CODE_BROWSER ?? (process.platform === "darwin" ? "open" : "xdg-open")
const child = spawn(browser, [`${base}${LAUNCH_PATH}${search}#${credential}`], { stdio: "ignore", detached: true })
child.on("error", () => fail(`could not start ${browser}`))
child.unref()
console.log(`Opening C3Code at ${base}/`)
