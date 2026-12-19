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
 * - O7: the app's own server can outlive it (the user's choice on quit). A file next to the
 *   config says which process it is, so the app opened again knows it as its own.
 * - Nothing here blocks: the Electron main process must answer the window while the server or
 *   a program is slow (Orca #53209). Slow work runs in other processes.
 */
import { execFile, spawn } from "node:child_process"
import {
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs"
import { join } from "node:path"

/** Must match apps/server/src/transport/Security.ts and files.ts (test/server.test.ts checks). */
export const LAUNCH_PATH = "/auth/launch"
export const LAUNCH_CREDENTIAL_FILE = "launch-credential"

export interface DesktopConfig {
  readonly port: number
  readonly dataDir: string
  /** Where the server's ptyd listens: the same default as the server's (test/server.test.ts checks). */
  readonly ptydSocket: string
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
  const config = parsed as { port?: unknown; dataDir?: unknown; ptydSocket?: unknown }
  if (typeof config.port !== "number" || !Number.isInteger(config.port) || config.port < 1 || config.port > 65535)
    return { problem: `${path} 里没有有效的 "port"。` }
  if (typeof config.dataDir !== "string" || config.dataDir === "") return { problem: `${path} 里没有 "dataDir"。` }
  const { port, dataDir, ptydSocket } = config
  return {
    port,
    dataDir,
    ptydSocket: typeof ptydSocket === "string" ? ptydSocket : join(dataDir, "ptyd", "ptyd.sock"),
  }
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

/** The C3Code server this app started, now or before it was last quit. */
export interface Started {
  readonly pid: number | null
  /** The Node and the checkout it runs from, for endTerminals. */
  readonly node: string
  readonly root: string
  /** Set when the process has exited: its code, or the signal that ended it (both null when not known). */
  readonly exited: () => { readonly code: number | null; readonly signal: string | null } | null
  readonly whenExited: Promise<void>
  readonly kill: (signal: "SIGTERM" | "SIGKILL") => void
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
    // Its own session, so it can go on when the app quits.
    { cwd: options.root, env: { ...options.env }, stdio: ["ignore", log, log], detached: true },
  )
  child.unref()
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
  const { node, root } = options
  return {
    pid: child.pid ?? null,
    node,
    root,
    exited: () => result,
    whenExited,
    kill: (signal) => void child.kill(signal),
  }
}

/**
 * Asks the server to stop (SIGTERM: it stops its agents first) and waits; after `graceMs` it
 * is killed. Resolves when the process has exited.
 */
export const stopServer = async (started: Started, graceMs = 20_000) => {
  if (started.exited() !== null) return
  started.kill("SIGTERM")
  const timer = setTimeout(() => started.kill("SIGKILL"), graceMs)
  await started.whenExited
  clearTimeout(timer)
}

// ---- O7: a server that goes on without the app ---------------------------------------------

/** Next to the config, which is what the app is opened with: the port and folders in it may change. */
export const recordPath = (configPath: string) => `${configPath}.server`

interface ServerRecord {
  readonly pid: number
  /** When the process started, as `ps` gives it: a pid alone may belong to another program by now. */
  readonly startTime: string
  readonly node: string
  readonly root: string
  /** What the server was started with; the config may have changed since. */
  readonly config: DesktopConfig
}

/** When this process started, or null when there is none. */
export const startTimeOf = (pid: number) =>
  new Promise<string | null>((resolve) => {
    const env = { LC_ALL: "C", TZ: "UTC" }
    execFile("/bin/ps", ["-o", "lstart=", "-p", String(pid)], { env, timeout: 5_000 }, (error, stdout) => {
      const text = stdout.trim().replace(/\s+/g, " ")
      resolve(error !== null || text === "" ? null : text)
    })
  })

/** Remembers the server this app just started. */
export const saveRecord = async (configPath: string, config: DesktopConfig, started: Started) => {
  if (started.pid === null) return
  const startTime = await startTimeOf(started.pid)
  if (startTime === null || started.exited() !== null) return
  const record: ServerRecord = { pid: started.pid, startTime, node: started.node, root: started.root, config }
  const next = `${recordPath(configPath)}.tmp`
  writeFileSync(next, `${JSON.stringify(record)}\n`, { mode: 0o600 })
  renameSync(next, recordPath(configPath))
}

export const removeRecord = (configPath: string) => rmSync(recordPath(configPath), { force: true })

const readRecord = (configPath: string): ServerRecord | null => {
  try {
    const { pid, startTime, node, root, config } = JSON.parse(
      readFileSync(recordPath(configPath), "utf8"),
    ) as ServerRecord
    const texts = [startTime, node, root, config.dataDir, config.ptydSocket]
    const whole = [pid, config.port].every((n) => Number.isInteger(n) && n > 1)
    return whole && texts.every((t) => typeof t === "string" && t !== "")
      ? { pid, startTime, node, root, config }
      : null
  } catch {
    return null
  }
}

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/**
 * The server an earlier run of this app started and left running, or null. Only the very
 * process that was recorded counts: the same pid and start time.
 */
export const findOwnServer = async (
  configPath: string,
): Promise<{ readonly started: Started; readonly config: DesktopConfig } | null> => {
  const record = readRecord(configPath)
  if (record === null || (await startTimeOf(record.pid)) !== record.startTime) return null
  const { pid, node, root, config } = record
  let gone = false
  // Not this process's child, so its exit is not reported: it is looked for.
  const whenExited = new Promise<void>((resolve) => {
    const timer = setInterval(() => {
      if (isAlive(pid)) return
      clearInterval(timer)
      gone = true
      resolve()
    }, 500)
    timer.unref()
  })
  const kill = (signal: "SIGTERM" | "SIGKILL") => {
    if (!gone && isAlive(pid)) process.kill(pid, signal)
  }
  return {
    config,
    started: { pid, node, root, exited: () => (gone ? { code: null, signal: null } : null), whenExited, kill },
  }
}

export interface RunningAgents {
  readonly chat: number
  readonly terminal: number
}

const isCount = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 0

/** How many agents the server runs, or null when it does not say in time. */
export const runningAgents = async (config: DesktopConfig, timeoutMs = 4_000): Promise<RunningAgents | null> => {
  try {
    const signal = AbortSignal.timeout(timeoutMs)
    const credential = readFileSync(join(config.dataDir, LAUNCH_CREDENTIAL_FILE), "utf8").trim()
    const session = await fetch(`${baseUrl(config)}/auth/session`, {
      method: "POST",
      headers: { authorization: `Bearer ${credential}` },
      signal,
    })
    const { token } = (await session.json()) as { token: string }
    const answer = await fetch(`${baseUrl(config)}/user/running`, {
      headers: { authorization: `Bearer ${token}` },
      signal,
    })
    const { chat, terminal } = (await answer.json()) as RunningAgents
    return answer.ok && isCount(chat) && isCount(terminal) ? { chat, terminal } : null
  } catch {
    return null
  }
}

/**
 * The terminals without a server (apps/server/src/endTerminals.ts, in a process of its own):
 * how many programs run in them ("count"), or ends them all and says how many could not be
 * ended ("stop"). Null when it could not be found out.
 */
export const endTerminals = (
  from: { readonly node: string; readonly root: string },
  socket: string,
  action: "count" | "stop",
) =>
  new Promise<number | null>((resolve) => {
    const args = [join(from.root, "apps/server/src/endTerminals.ts"), socket, action]
    execFile(from.node, args, { cwd: from.root, timeout: 40_000 }, (error, stdout) => {
      if (error !== null) return resolve(null)
      try {
        const answer = JSON.parse(stdout) as { running?: unknown; left?: unknown }
        const n = action === "count" ? answer.running : answer.left
        resolve(isCount(n) ? n : null)
      } catch {
        resolve(null)
      }
    })
  })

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

const TAIL_BYTES = 20_000

/** The last lines of the server's log, for the page shown when it does not start. Reads only its end. */
export const logTail = (logPath: string, lines = 30) => {
  if (!existsSync(logPath)) return ""
  const file = openSync(logPath, "r")
  try {
    const { size } = fstatSync(file)
    const buffer = Buffer.alloc(Math.min(size, TAIL_BYTES))
    const read = readSync(file, buffer, 0, buffer.length, size - buffer.length)
    return buffer.subarray(0, read).toString("utf8").split("\n").slice(-lines).join("\n")
  } finally {
    closeSync(file)
  }
}
