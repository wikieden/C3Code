/**
 * The desktop app's C3Code server, as T3 Code's and Orca's Electron apps manage theirs: it reads
 * the config `pnpm c3code init` wrote, starts the server from the user's C3Code checkout, waits
 * until it answers, and stops it when the app quits. Nothing here imports Electron, so it is
 * tested on its own.
 *
 * - The server is not bundled into the app (the user's decision, 2026-12-08): bundling it would
 *   also ship the Claude Agent SDK, which waits for Anthropic's answer (M8 §6 item 5).
 * - An app opened from the Finder does not get the login shell's environment, so it is read from
 *   `$SHELL -ilc`, as the server reads it for the agents (apps/server/src/infra/shellEnv.ts). The keys
 *   in it (ANTHROPIC_API_KEY, DEEPSEEK_API_KEY) then reach the server as they do from a terminal.
 * - The Node is the checkout's pinned one (`corepack pnpm exec node`), not whatever is first on
 *   the PATH, which can be older than C3Code supports.
 * - A server that is already running (started in a terminal) is used, and left running on quit:
 *   the app stops only what it started.
 */
import { type ChildProcess, spawn } from "node:child_process"
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, statSync, writeSync } from "node:fs"
import { join } from "node:path"

/** Must match apps/server/src/transport/Security.ts and files.ts (test/server.test.ts checks). */
export const LAUNCH_PATH = "/auth/launch"
export const LAUNCH_CREDENTIAL_FILE = "launch-credential"

export interface DesktopConfig {
  readonly port: number
  readonly dataDir: string
}

/** The parts of config.json the app needs, or why it cannot be used. Never prints a value. */
export const readConfig = (path: string): DesktopConfig | { readonly problem: string } => {
  if (!existsSync(path)) return { problem: `${path} 不存在。` }
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"))
  } catch {
    return { problem: `${path} 不是有效的 JSON。` }
  }
  const config = parsed as { port?: unknown; dataDir?: unknown }
  if (typeof config.port !== "number" || !Number.isInteger(config.port) || config.port < 1 || config.port > 65535)
    return { problem: `${path} 里没有有效的 "port"。` }
  if (typeof config.dataDir !== "string" || config.dataDir === "") return { problem: `${path} 里没有 "dataDir"。` }
  return { port: config.port, dataDir: config.dataDir }
}

/** Only 127.0.0.1: `localhost` would get a separate cookie (as `pnpm c3code open`). */
export const baseUrl = (config: DesktopConfig) => `http://127.0.0.1:${config.port}`

/** The current launch credential. The server replaces it after each use, so this can be read again. */
export const launchUrl = (config: DesktopConfig) => {
  const file = join(config.dataDir, LAUNCH_CREDENTIAL_FILE)
  if (!existsSync(file)) return null
  const credential = readFileSync(file, "utf8").trim()
  // The part after `#` never reaches the server or a log.
  return credential === "" ? null : `${baseUrl(config)}${LAUNCH_PATH}#${credential}`
}

/** True when a C3Code server answers at the config's port. */
export const isUp = (config: DesktopConfig, timeoutMs = 2_000) =>
  fetch(`${baseUrl(config)}${LAUNCH_PATH}`, { signal: AbortSignal.timeout(timeoutMs) }).then(
    (response) => response.ok,
    () => false,
  )

const ENV_START = "C3DESKTOP-ENV"
const NODE_START = "C3DESKTOP-NODE"
const END = "C3DESKTOP-END"
/** Passes the checkout's folder to the login shell; removed from what the server gets. */
const ROOT_VAR = "C3DESKTOP_ROOT"

export interface LoginShell {
  readonly env: Readonly<Record<string, string>>
  /** The checkout's pinned Node, or null when it could not be found. */
  readonly node: string | null
}

/** Reads the output of the login shell's script below. Pure. */
export const parseLoginShell = (text: string): LoginShell | null => {
  const envAt = text.indexOf(`\0${ENV_START}\0`)
  const nodeAt = text.indexOf(`\0${NODE_START}\0`)
  const endAt = text.indexOf(`\0${END}\0`)
  if (envAt === -1 || nodeAt === -1 || endAt === -1 || !(envAt < nodeAt && nodeAt < endAt)) return null
  const env: Record<string, string> = {}
  for (const entry of text.slice(envAt + ENV_START.length + 2, nodeAt).split("\0")) {
    const eq = entry.indexOf("=")
    if (eq > 0) env[entry.slice(0, eq)] = entry.slice(eq + 1)
  }
  delete env[ROOT_VAR]
  const lines = text
    .slice(nodeAt + NODE_START.length + 2, endAt)
    .split("\n")
    .map((line) => line.trim())
  const node = lines.findLast((line) => line.startsWith("/") && line.endsWith("/node")) ?? null
  return { env, node }
}

/**
 * The login shell's environment and the checkout's Node. Markers separate them from anything
 * the shell's own startup files print. The shell starts from a minimal environment, as it would
 * for a new terminal window.
 */
export const readLoginShell = (root: string, home: string, timeoutMs = 90_000) =>
  new Promise<LoginShell>((resolve, reject) => {
    const shell = process.env.SHELL ?? "/bin/zsh"
    const script = [
      `printf '\\0${ENV_START}\\0'`,
      "/usr/bin/env -0",
      `printf '\\0${NODE_START}\\0'`,
      `cd "$${ROOT_VAR}" && corepack pnpm exec node -p process.execPath`,
      `printf '\\0${END}\\0'`,
    ].join("; ")
    const child = spawn(shell, ["-ilc", script], {
      cwd: root,
      env: {
        HOME: home,
        USER: process.env.USER ?? "",
        LOGNAME: process.env.LOGNAME ?? process.env.USER ?? "",
        SHELL: shell,
        PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
        TMPDIR: process.env.TMPDIR ?? "/tmp",
        LANG: process.env.LANG ?? "en_US.UTF-8",
        [ROOT_VAR]: root,
      },
      stdio: ["ignore", "pipe", "ignore"],
    })
    const chunks: Array<Buffer> = []
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk))
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs)
    child.on("error", (error) => {
      clearTimeout(timer)
      reject(error)
    })
    child.on("close", () => {
      clearTimeout(timer)
      const parsed = parseLoginShell(Buffer.concat(chunks).toString("utf8"))
      if (parsed === null) reject(new Error(`无法读取登录 shell（${shell}）的环境。`))
      else resolve(parsed)
    })
  })

export interface Started {
  readonly child: ChildProcess
  /** Set when the process has exited: its code, or the signal that ended it. */
  readonly exited: () => { readonly code: number | null; readonly signal: string | null } | null
  readonly whenExited: Promise<void>
}

/** Starts `node <root>/apps/server/src/main.ts <config>`, its output appended to `logPath` (0600). */
export const startServer = (options: {
  readonly root: string
  readonly node: string
  readonly env: Readonly<Record<string, string>>
  readonly configPath: string
  readonly logPath: string
  readonly main?: string
}): Started => {
  mkdirSync(join(options.logPath, ".."), { recursive: true, mode: 0o700 })
  const log = openSync(options.logPath, "a", 0o600)
  writeSync(log, `\n--- ${new Date().toISOString()} C3Code desktop: starting the server ---\n`)
  const child = spawn(
    options.node,
    [options.main ?? join(options.root, "apps/server/src/main.ts"), options.configPath],
    { cwd: options.root, env: { ...options.env }, stdio: ["ignore", log, log] },
  )
  closeSync(log)
  let result: { code: number | null; signal: string | null } | null = null
  const whenExited = new Promise<void>((resolve) => {
    child.on("exit", (code, signal) => {
      result = { code, signal }
      resolve()
    })
    child.on("error", () => {
      result ??= { code: null, signal: null }
      resolve()
    })
  })
  return { child, exited: () => result, whenExited }
}

/**
 * Asks the server to stop (SIGTERM: it stops its agents first) and waits; after `graceMs` it
 * is killed. Resolves when the process has exited.
 */
export const stopServer = async (started: Started, graceMs = 20_000) => {
  if (started.exited() !== null) return
  started.child.kill("SIGTERM")
  const timer = setTimeout(() => started.child.kill("SIGKILL"), graceMs)
  await started.whenExited
  clearTimeout(timer)
}

/** Waits until the server answers, or it exits, or the time is up. */
export const waitUntilUp = async (config: DesktopConfig, started: Started | null, timeoutMs = 60_000) => {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (started?.exited() != null) return false
    if (await isUp(config, 1_000)) return true
    await new Promise((done) => setTimeout(done, 250))
  }
  return false
}

/** The last lines of the server's log, for the page shown when it does not start. */
export const logTail = (logPath: string, lines = 30) => {
  if (!existsSync(logPath)) return ""
  const size = statSync(logPath).size
  const text = readFileSync(logPath, "utf8").slice(Math.max(0, size - 20_000))
  return text.split("\n").slice(-lines).join("\n")
}
