/**
 * Runs the user's installed Codex as `codex app-server`, one per agent.
 *
 *   node codex-bridge.ts --cli <codex program> --model <id> --home-root <dir>
 *     [--auth api-key|subscription] [--codex-home <folder>] [--home-mode own|shared] [--report <file>]
 *
 * R0 STAGE: it starts Codex, opens a thread with C3Code's MCP server and reports
 * ready. It never starts a turn. A turn from C3Code stops it, because turns come in R1.
 *
 * Only the stable app-server API is used (no `experimentalApi`). The C3Code
 * credential goes only in the `thread/start` request over stdio.
 *
 * - api-key: a new, empty CODEX_HOME. The API key goes only in Codex's environment,
 *   named by `env_key`.
 * - subscription, own: CODEX_HOME is a folder that holds only a ChatGPT login made
 *   for C3Code's tests (`--codex-home`). The bridge writes its settings there.
 * - subscription, shared: CODEX_HOME is the user's own ~/.codex, as the user chose
 *   on 2026-12-01. Nothing is written there: settings go as `-c` overrides, the
 *   thread is ephemeral, and the user's MCP servers are turned off for this thread.
 *
 * The bridge never reads a login file.
 */
import { type ChildProcess, spawn } from "node:child_process"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { configToml, KEY_NAME, sharedOverrides } from "./codexConfig.ts"
import {
  type BridgeHello,
  isAuth,
  isObject,
  type Json,
  makeReport,
  MARKER,
  parseHello,
  pause,
  readArgs,
  readStdin,
  send,
} from "./common.ts"

const SERVER = "c3code"
const READY_LIMIT_MS = 40_000
const args = readArgs(
  process.argv.slice(2),
  ["cli", "model", "home-root"],
  ["report", "auth", "codex-home", "home-mode"],
)
const auth = args.auth ?? "api-key"
if (!isAuth(auth)) throw new Error(`unknown --auth ${auth}`)
const shared = args["home-mode"] === "shared"
if (shared && auth !== "subscription") throw new Error("the shared home is only for a subscription")
const report = makeReport(args.report)
const launchId = process.env[MARKER] ?? ""

let child: ChildProcess | null = null
let nextId = 1
const pending = new Map<number, { readonly resolve: (value: Json) => void; readonly reject: (error: Error) => void }>()
const startup = new Map<string, string>()
const warnings: Array<string> = []

const running = (proc: ChildProcess | null): proc is ChildProcess =>
  proc !== null && proc.exitCode === null && proc.signalCode === null

const exit = async (code: number) => {
  report.write()
  const proc = child
  if (running(proc)) {
    // Close its input first, so Codex can end by itself. C3Code checks the whole group after.
    const ended = new Promise((done) => proc.once("exit", done))
    proc.stdin?.end()
    await Promise.race([ended, pause(2_000)])
    if (running(proc)) proc.kill("SIGTERM")
  }
  report.write()
  process.exit(code)
}

const write = (message: Json) => child?.stdin?.write(`${JSON.stringify(message)}\n`)

const request = (method: string, params: Json, limitMs = 20_000) =>
  new Promise<Json>((resolve, reject) => {
    const id = nextId++
    pending.set(id, { resolve, reject })
    write({ id, method, params })
    setTimeout(() => {
      if (pending.delete(id)) reject(new Error(`${method} timed out`))
    }, limitMs).unref()
  }).then((result) => {
    report.count(`response:${method}`)
    return result
  })

const onMessage = (message: Json) => {
  const { id, method } = message
  if (method === undefined && typeof id === "number" && pending.has(id)) {
    const waiter = pending.get(id)!
    pending.delete(id)
    if (isObject(message.error)) {
      waiter.reject(new Error(`code ${String(message.error.code)}: ${String(message.error.message)}`.slice(0, 300)))
    } else waiter.resolve(isObject(message.result) ? message.result : {})
    return
  }
  report.count(`${id === undefined ? "notification" : "request"}:${String(method)}`)
  if (method === "mcpServer/startupStatus/updated" && isObject(message.params)) {
    const { name, status } = message.params
    if (typeof name === "string" && typeof status === "string") startup.set(name, status)
  }
  if (method === "remoteControl/status/changed" && isObject(message.params)) {
    // The status only. Installation and environment ids are not recorded.
    report.set("remoteControl", String(message.params.status).slice(0, 40))
  }
  if (method === "configWarning" && isObject(message.params)) {
    warnings.push(String(message.params.summary).slice(0, 300))
    report.set("configWarnings", warnings)
  }
  // C3Code decides about everything else, including every request for approval.
  send({ kind: "rpc", message })
}

interface ServerStatus {
  readonly name: string
  readonly pluginId: string | null
  readonly runtimeStatus: string | null
  readonly tools: ReadonlyArray<string>
  readonly toolsError: "present" | null
}

/** Every page of `mcpServerStatus/list`. Names, plugin, status and tool names only. */
const listServers = async (threadId: string): Promise<ReadonlyArray<ServerStatus>> => {
  const out: Array<ServerStatus> = []
  let cursor: string | null = null
  for (let page = 0; page < 50; page++) {
    const result: Json = await request("mcpServerStatus/list", {
      threadId,
      ...(cursor === null ? {} : { cursor }),
    })
    for (const s of Array.isArray(result.data) ? result.data.filter(isObject) : []) {
      out.push({
        name: String(s.name),
        pluginId: typeof s.pluginId === "string" ? s.pluginId : null,
        runtimeStatus: typeof s.runtimeStatus === "string" ? s.runtimeStatus : null,
        tools: isObject(s.tools)
          ? Object.values(s.tools).flatMap((t) => (isObject(t) && typeof t.name === "string" ? [t.name] : []))
          : [],
        toolsError: s.toolsError === null || s.toolsError === undefined ? null : "present",
      })
    }
    cursor = typeof result.nextCursor === "string" ? result.nextCursor : null
    if (cursor === null) return out
  }
  throw new Error("mcpServerStatus/list did not end")
}

/**
 * Installed plugins that are on. `plugin/installed` reads the plugin catalog; unlike
 * `mcpServerStatus/list` without a thread, it does not start any MCP server.
 */
const enabledPlugins = async (): Promise<ReadonlyArray<string>> => {
  const result = await request("plugin/installed", {})
  const markets = Array.isArray(result.marketplaces) ? result.marketplaces.filter(isObject) : []
  return markets
    .flatMap((m) => (Array.isArray(m.plugins) ? m.plugins.filter(isObject) : []))
    .filter((p) => p.installed === true && p.enabled === true && typeof p.id === "string")
    .map((p) => p.id as string)
}

/**
 * Thread settings that turn off every MCP server but C3Code's, without starting
 * any: the user's configured servers by name, and every enabled plugin as a whole,
 * with its servers. A name with a dot cannot be addressed this way, so it is reported.
 */
const disableServers = (servers: ReadonlyArray<string>, plugins: ReadonlyArray<string>) => {
  const config: Record<string, unknown> = {}
  const unaddressable: Array<string> = []
  for (const name of servers) {
    if (name === SERVER) continue
    if (name.includes(".")) unaddressable.push(name)
    else config[`mcp_servers.${name}.enabled`] = false
  }
  for (const id of plugins) {
    if (id.includes(".")) unaddressable.push(id)
    else config[`plugins.${id}.enabled`] = false
  }
  return { config, unaddressable }
}

/** Only the settings R0 checks. Values are copied, never whole layers or origins. */
const pick = (config: Json) => {
  const get = (path: string) =>
    path.split(".").reduce<unknown>((value, key) => (isObject(value) ? value[key] : undefined), config)
  const keys = [
    "model",
    "model_provider",
    "forced_login_method",
    "cli_auth_credentials_store",
    "approval_policy",
    "approvals_reviewer",
    "sandbox_mode",
    "web_search",
    "analytics.enabled",
    "features.shell_tool",
    "features.multi_agent",
    "agents.enabled",
    "shell_environment_policy.inherit",
    "features.hooks",
    "features.apps",
    "features.memories",
    "memories.use_memories",
    "memories.generate_memories",
    "skills.bundled.enabled",
    "plugins._default.enabled",
    "history.persistence",
  ]
  const servers = get("mcp_servers")
  return {
    ...Object.fromEntries(keys.map((key) => [key, get(key) ?? null])),
    mcpServers: isObject(servers) ? Object.keys(servers) : [],
  }
}

const start = async (hello: BridgeHello) => {
  report.hide(hello.token)
  report.hide(hello.secret)
  if (hello.resume !== null) throw new Error("resuming is not supported in R0")
  if (auth === "api-key" && hello.secret === null) throw new Error("no API key was given")
  if (auth === "subscription" && args["codex-home"] === undefined) throw new Error("no login folder was given")
  const home = mkdtempSync(join(args["home-root"], "codex-"))
  const codexHome = auth === "subscription" ? args["codex-home"]! : join(home, "codex-home")
  if (auth === "api-key") mkdirSync(codexHome, { mode: 0o700 })
  mkdirSync(join(home, "tmp"), { mode: 0o700 })
  if (!shared) writeFileSync(join(codexHome, "config.toml"), configToml(args.model, auth), { mode: 0o600 })
  const cliArgs = ["app-server", ...(shared ? sharedOverrides(args.model).flatMap((o) => ["-c", o]) : [])]
  const env: Record<string, string> = {
    PATH: "/usr/bin:/bin",
    // Shared: the real home, so Codex finds the user's login wherever it keeps it.
    // This bridge runs without HOME, so homedir() comes from the system user record.
    HOME: shared ? homedir() : home,
    CODEX_HOME: codexHome,
    TMPDIR: join(home, "tmp"),
    ...(auth === "api-key" && hello.secret !== null ? { [KEY_NAME]: hello.secret } : {}),
    [MARKER]: launchId,
  }
  report.set("auth", auth)
  report.set("homeMode", shared ? "shared" : "own")
  report.set("spawn", { command: args.cli, args: cliArgs, envNames: Object.keys(env).toSorted() })
  // Same process group as this bridge, so C3Code's process checks find it.
  const proc = spawn(args.cli, cliArgs, { cwd: process.cwd(), env, stdio: ["pipe", "pipe", "pipe"] })
  child = proc
  let stderrBytes = 0
  proc.stderr.on("data", (chunk: Buffer) => {
    stderrBytes += chunk.length
    report.set("stderrBytes", stderrBytes)
  })
  proc.on("exit", (code, signal) => {
    report.set("cliExit", { code, signal })
    for (const waiter of pending.values()) waiter.reject(new Error("codex exited"))
    pending.clear()
    void exit(code === 0 ? 0 : 4)
  })
  createInterface({ input: proc.stdout }).on("line", (text) => {
    let value: unknown
    try {
      value = JSON.parse(text)
    } catch {
      report.count("not-json")
      return send({ kind: "rpc", message: { method: "c3code/notJson" } })
    }
    if (isObject(value)) onMessage(value)
  })

  const init = await request("initialize", {
    clientInfo: { name: "c3code_m1", title: "C3Code M1", version: "0.0.0" },
    capabilities: { experimentalApi: false },
  })
  report.set("initialize", { userAgent: init.userAgent ?? null, platformOs: init.platformOs ?? null })
  write({ method: "initialized" })

  const account = await request("account/read", { refreshToken: false })
  const info = isObject(account.account) ? account.account : {}
  // The type and plan only. The account's email is never recorded.
  report.set("account", {
    type: info.type ?? null,
    planType: typeof info.planType === "string" ? info.planType : null,
    requiresOpenaiAuth: account.requiresOpenaiAuth ?? null,
  })

  const config = await request("config/read", { includeLayers: false, cwd: process.cwd() })
  const settings = isObject(config.config) ? pick(config.config) : null
  report.set("config", settings)
  // The user's own MCP servers and plugins stay configured but are off for this
  // thread. They are found without starting them: listing MCP status before a thread
  // starts every server (seen in the third real R0, including ssh connections).
  const disabledNames = shared ? (settings?.mcpServers ?? []).filter((name) => name !== SERVER) : []
  const disabledPlugins = shared ? await enabledPlugins() : []
  const off = disableServers(disabledNames, disabledPlugins)
  report.set("disabledServers", disabledNames)
  report.set("disabledPlugins", disabledPlugins)
  if (off.unaddressable.length > 0) report.set("serversNotDisabled", off.unaddressable)

  const thread = await request("thread/start", {
    cwd: process.cwd(),
    model: args.model,
    approvalPolicy: "on-request",
    approvalsReviewer: "user",
    sandbox: "read-only",
    serviceName: "c3code-m1",
    ...(shared ? { ephemeral: true } : {}),
    config: {
      ...off.config,
      [`mcp_servers.${SERVER}`]: { url: hello.mcpUrl, http_headers: { Authorization: `Bearer ${hello.token}` } },
    },
  })
  const created = isObject(thread.thread) ? thread.thread : {}
  const threadId = typeof created.id === "string" ? created.id : ""
  report.set("thread", {
    approvalPolicy: thread.approvalPolicy ?? null,
    approvalsReviewer: thread.approvalsReviewer ?? null,
    sandbox: thread.sandbox ?? null,
    instructionSources: thread.instructionSources ?? null,
    model: thread.model ?? null,
    modelProvider: thread.modelProvider ?? null,
    ephemeral: created.ephemeral ?? null,
    hasSessionFile: typeof created.path === "string",
    cliVersion: created.cliVersion ?? null,
  })
  if (typeof created.path === "string") report.set("sessionFile", created.path)

  const deadline = Date.now() + READY_LIMIT_MS
  while (startup.get(SERVER) !== "ready" && startup.get(SERVER) !== "failed" && Date.now() < deadline) await pause(200)
  const listed = await listServers(threadId)
  report.set("mcpServers", listed)
  const ours = listed.find((s) => s.name === SERVER)
  // Another MCP server would give the agent tools C3Code does not control. One that
  // C3Code turned off may still be listed, but only as disabled and with no tools.
  const isOff = (s: ServerStatus) =>
    (disabledNames.includes(s.name) || (s.pluginId !== null && disabledPlugins.includes(s.pluginId))) &&
    s.tools.length === 0 &&
    s.runtimeStatus === "disabled"
  const others = listed.filter((s) => s.name !== SERVER && !isOff(s)).map((s) => s.name)
  const connected =
    startup.get(SERVER) === "ready" && ours !== undefined && ours.toolsError === null && others.length === 0
  const tools = [...(ours?.tools ?? [])]
  report.set("ready", { connected, startupStatus: startup.get(SERVER) ?? null, otherServers: others })
  report.write()
  send({
    kind: "ready",
    sessionId: threadId === "" ? "none" : threadId,
    tools,
    mcp: connected ? "connected" : "failed",
  })
}

let started = false
readStdin(
  (value) => {
    if (!started) {
      const hello = parseHello(value)
      started = true
      if (hello === null) return void exit(2)
      start(hello).catch((error: unknown) => {
        report.error("start", error)
        send({ kind: "ready", sessionId: "none", tools: [], mcp: "failed" })
        report.write()
      })
      return
    }
    if (value.kind === "reply" && isObject(value.message)) return void write(value.message)
    if (value.kind === "turn") {
      report.error("turn", "turns are not supported in R0")
      return void exit(3)
    }
    report.count("unknown-from-c3code")
  },
  () => void exit(0),
)

// Never outlive a test run that went wrong.
setTimeout(() => void exit(9), 10 * 60_000).unref()
