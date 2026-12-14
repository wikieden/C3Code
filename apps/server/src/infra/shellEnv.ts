/**
 * The user's shell environment, which the CLIs start from (chosen by the user on
 * 2026-12-03, to work as Orca does). Orca reads the login shell's variables with
 * `$SHELL -ilc` and passes them all to Codex and Claude, except another agent
 * session's markers. C3Code does the same and also keeps for itself the variables that
 * decide which login and which service a CLI uses, since it sets those for each launch.
 *
 * Only names are ever recorded. Values may hold the user's own secrets.
 */
import { spawn } from "node:child_process"
import { userInfo } from "node:os"

export type Env = Readonly<Record<string, string | undefined>>

/** Where the environment came from: the login shell, or this process when that failed. */
export type EnvSource = "login shell" | "this process"

const START = "__C3CODE_SHELL_ENV_START__"
const END = "__C3CODE_SHELL_ENV_END__"

const defined = (env: Env): Record<string, string> =>
  Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined))

/** The variables between the markers in `env -0` output, or null when the markers are missing. */
export const parseEnvOutput = (output: Buffer): Record<string, string> | null => {
  const start = output.indexOf(Buffer.from(`\0${START}\0`))
  const end = start === -1 ? -1 : output.indexOf(Buffer.from(`\0${END}\0`), start + START.length + 2)
  if (start === -1 || end === -1) return null
  const env: Record<string, string> = {}
  for (const entry of output
    .subarray(start + START.length + 2, end)
    .toString("utf8")
    .split("\0")) {
    const at = entry.indexOf("=")
    if (at > 0) env[entry.slice(0, at)] = entry.slice(at + 1)
  }
  return Object.keys(env).length > 0 ? env : null
}

/**
 * Runs the user's login shell once, as Orca does, and reads the variables it exports.
 * Anything the shell's startup files print before or after is ignored. On any failure,
 * or after `timeoutMs`, it falls back to this process's environment.
 */
export const captureShellEnv = (
  options: { readonly shell?: string; readonly env?: Env; readonly timeoutMs?: number } = {},
): Promise<{ readonly source: EnvSource; readonly env: Record<string, string> }> => {
  const base = defined(options.env ?? process.env)
  const fallback = { source: "this process" as const, env: base }
  const shell = options.shell ?? base.SHELL ?? userInfo().shell ?? undefined
  if (shell === undefined || shell === "") return Promise.resolve(fallback)
  return new Promise((resolve) => {
    const chunks: Array<Buffer> = []
    let done = false
    const finish = (env: Record<string, string> | null) => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve(env === null ? fallback : { source: "login shell", env })
    }
    const child = spawn(shell, ["-ilc", `printf '\\0${START}\\0'; /usr/bin/env -0; printf '\\0${END}\\0'`], {
      env: base,
      stdio: ["ignore", "pipe", "ignore"],
      // Its own process group, so a timeout also stops anything its startup files began.
      detached: true,
    })
    const timer = setTimeout(() => {
      try {
        if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL")
      } catch {
        // Already gone.
      }
      finish(null)
    }, options.timeoutMs ?? 5_000)
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk))
    child.on("error", () => finish(null))
    child.on("close", () => finish(parseEnvOutput(Buffer.concat(chunks))))
  })
}

/** Another agent session's markers: they do not belong to a CLI that C3Code starts (Orca's list). */
export const SESSION_MARKERS = [
  "CLAUDECODE",
  "CLAUDE_CODE_CHILD_SESSION",
  "CLAUDE_CODE_SESSION_ID",
  "CLAUDE_CODE_BRIDGE_SESSION_ID",
  "CLAUDE_CODE_HOST_SESSION_ID",
  "CLAUDE_CODE_SESSION_ATTENDED",
  "CLAUDE_CODE_MESSAGING_SOCKET",
  "CLAUDE_CODE_MESSAGING_TOKEN",
  "CLAUDE_CODE_EXECPATH",
  "CLAUDE_CODE_ENTRYPOINT",
  "CLAUDE_CODE_DESKTOP_APP_VERSION",
  "CLAUDE_EFFORT",
  "CLAUDE_PID",
  "CLAUDE_AGENT_SDK_VERSION",
  "CODEX_THREAD_ID",
  "CODEX_SESSION_ID",
  "CODEX_TOOL_CALL_ID",
  "CODEX_VERSION",
  "CODEX_CI",
  "CODEX_PERMISSION_PROFILE",
  "CODEX_APPLY_PATCH_PRESERVE_LINE_ENDINGS",
  "CODEX_PLUGIN_METRICS_OUTPUT",
] as const

/**
 * Which login and which service a CLI uses. C3Code sets these for each launch, so a
 * value in the user's shell (an API key, another config folder, Bedrock) can never
 * replace the login the user chose for the run. Claude Code's own proxy addresses are
 * here too: it is not known whether they keep loopback, and C3Code's credential, off
 * the proxy (src/proxy.ts).
 */
export const LOGIN_NAMES = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "CLAUDE_CONFIG_DIR",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
  "CLAUDE_CODE_USE_FOUNDRY",
  "CLAUDE_CODE_HTTP_PROXY",
  "CLAUDE_CODE_HTTPS_PROXY",
  "OPENAI_API_KEY",
  "OPENAI_BASE_URL",
  "CODEX_API_KEY",
  "CODEX_HOME",
  // dsh's key: the server reads it once and gives it to dsh's bridge alone, on stdin (M8 run 6).
  "DEEPSEEK_API_KEY",
] as const

const REMOVED = new Set<string>([...SESSION_MARKERS, ...LOGIN_NAMES])

/** C3Code's own variables start with this. Only C3Code sets them. */
const OWN_PREFIX = "C3_"

/** The user's environment as a CLI's base: everything except the names above. */
export const agentBaseEnv = (env: Env) => filtered(env, REMOVED)

/**
 * O3: the secrets among LOGIN_NAMES. A CLI in a terminal uses the user's own login, as it
 * would in the user's own terminal: where that login lives (CLAUDE_CONFIG_DIR, CODEX_HOME)
 * and which service it uses stay. C3Code passes it no key or token, so these go.
 */
export const LOGIN_SECRETS = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "OPENAI_API_KEY",
  "CODEX_API_KEY",
  "DEEPSEEK_API_KEY",
] as const

const TERMINAL_REMOVED = new Set<string>([...SESSION_MARKERS, ...LOGIN_SECRETS])

/** The user's environment as the base of a CLI in a terminal (O3). */
export const terminalBaseEnv = (env: Env) => filtered(env, TERMINAL_REMOVED)

const filtered = (env: Env, removedNames: ReadonlySet<string>) => {
  const kept: Record<string, string> = {}
  const removed: Array<string> = []
  for (const [name, value] of Object.entries(defined(env))) {
    if (removedNames.has(name) || name.startsWith(OWN_PREFIX)) removed.push(name)
    else kept[name] = value
  }
  return { env: kept, removed: removed.toSorted() }
}
