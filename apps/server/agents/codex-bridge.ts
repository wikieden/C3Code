/**
 * Runs the user's installed Codex as `codex app-server`, one per agent.
 *
 *   node codex-bridge.ts --cli <codex program> --model <id> --home-root <dir>
 *     [--auth api-key|subscription] [--codex-home <folder>] [--home-mode own|shared] [--report <file>] [--max-life-ms <ms>]
 *
 * It starts Codex, opens a thread with C3Code's MCP server and C3Code's instructions
 * (`developerInstructions`), and reports ready. Each turn from C3Code goes in as
 * `turn/start`, with C3Code's turn id as the request id, so the reply can be matched.
 * C3Code's MCP tools run without asking (`default_tools_approval_mode = "approve"`);
 * every other approval is decided by C3Code. Without worker tools it denies them all;
 * a worker with tools (M3) gets a workspace-write sandbox with no network, and each
 * request goes to the user (the thread's policy is `untrusted`, reviewer `user`, plus
 * C3Code's rules in the worker's `.codex/rules`; see agents/codexConfig.ts).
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
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { proxyEnv, proxySummary } from "../src/infra/proxy.ts"
import { agentBaseEnv } from "../src/infra/shellEnv.ts"
import {
  cliErrorLine,
  configToml,
  KEY_NAME,
  RULES_DISABLED,
  RULES_LOG,
  rulesLoadedFrom,
  sharedOverrides,
  trustOverride,
  trustToml,
  WORKER_RULES,
  WORKER_RULES_DIR,
  WORKER_RULES_FILE,
  isReviewerRead,
  reviewerConfigToml,
  WORKER_THREAD_POLICY,
  workerConfigToml,
} from "./codexConfig.ts"
import {
  type BridgeHello,
  isAuth,
  isObject,
  type Json,
  makeReport,
  MARKER,
  parseHello,
  parseTurn,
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
  ["report", "auth", "codex-home", "home-mode", "max-life-ms"],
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
const codexWarnings: Array<string> = []
let threadId = ""
let isReady = false
/** Per turn: how it ended and what it used. No text is recorded. */
const turns = new Map<string, Record<string, unknown>>()
const turnRecord = (id: string) => {
  let record = turns.get(id)
  if (record === undefined) turns.set(id, (record = { turnId: id }))
  return record
}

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

/**
 * How long the bridge waits for one app-server request. Every request is made before
 * the agent is ready, and Codex reaches OpenAI before it answers some of them. Behind a
 * slow proxy, 20 seconds was not enough for `plugin/installed` (Codex R0 on 2026-12-02,
 * chatgpt.com taking 11.9 seconds to answer), so it is 60.
 */
const REQUEST_LIMIT_MS = 60_000

const request = (method: string, params: Json, limitMs = REQUEST_LIMIT_MS) =>
  new Promise<Json>((resolve, reject) => {
    const id = nextId++
    pending.set(id, { resolve, reject })
    write({ id, method, params })
    setTimeout(() => {
      if (pending.delete(id)) reject(new Error(`${method} timed out after ${limitMs / 1000} s`))
    }, limitMs).unref()
  }).then((result) => {
    report.count(`response:${method}`)
    return result
  })

/**
 * Codex's ChatGPT sign-in step ("workspace routing discovery") sometimes fails or times out
 * at `account/read` or `thread/start`, then works again at once (R2 on 2026-12-02; Codex T0
 * and T2 on 2026-12-04; 18 starts in a row worked when tried again). Neither request starts a
 * turn or uses the model, so each is tried again, only for that error. Every retry is recorded
 * under `routingRetries`. T2 on 2026-12-05 failed three tries within 6 seconds on both workers,
 * while threads opened normally a few minutes later, so the waits now cover about 40 seconds
 * (well inside the 3-minute ready limit).
 */
export const ROUTING_ERROR = /workspace routing discovery (failed|timed out)/
/** Waits before each new try; one more try than waits. */
export const ROUTING_WAITS_MS = [2_000, 5_000, 10_000, 20_000]
const routingRetries: Array<string> = []

const requestWithRetry = async (method: string, params: Json): Promise<Json> => {
  for (let attempt = 1; ; attempt++) {
    try {
      return await request(method, params)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const wait = ROUTING_WAITS_MS[attempt - 1]
      if (!ROUTING_ERROR.test(message) || wait === undefined) throw error
      routingRetries.push(`${method}: ${message}`)
      report.set("routingRetries", routingRetries)
      await new Promise((done) => setTimeout(done, wait))
    }
  }
}

/**
 * M8 finding 10 (your decision): a reviewer with tools reads the merged result through the shell.
 * Codex 0.174.0 asks about every command under `untrusted`, even `cat` (M8 run 10), and C3Code
 * refuses all of a reviewer's requests. So the bridge itself accepts a reviewer's request when
 * Codex says every action in it only reads (read, listFiles, search) and nothing asks for more
 * (a folder to write, network). The sandbox stays read-only with no network. Every other
 * request goes to C3Code, which refuses it. A read that ran is recorded by C3Code's adapter,
 * as any command that ran without C3Code's approval.
 */
let reviewerReads = false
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
  report.count(
    method === undefined
      ? `response:${String(id)}`
      : `${id === undefined ? "notification" : "request"}:${String(method)}`,
  )
  const params = isObject(message.params) ? message.params : {}
  if (method === "thread/tokenUsage/updated" && typeof params.turnId === "string" && isObject(params.tokenUsage)) {
    turnRecord(params.turnId).tokenUsage = params.tokenUsage.total ?? null
    report.set("turns", [...turns.values()])
  }
  if (method === "turn/completed" && isObject(params.turn) && typeof params.turn.id === "string") {
    const record = turnRecord(params.turn.id)
    record.status = params.turn.status ?? null
    record.durationMs = params.turn.durationMs ?? null
    record.error = isObject(params.turn.error) ? (params.turn.error.codexErrorInfo ?? "present") : null
    report.set("turns", [...turns.values()])
  }
  if ((method === "item/started" || method === "item/completed") && isObject(params.item)) {
    report.count(`${method}:${String(params.item.type)}`)
  }
  if (method === "mcpServer/startupStatus/updated" && isObject(message.params)) {
    const { name, status } = message.params
    if (typeof name === "string" && typeof status === "string") startup.set(name, status)
  }
  if (method === "remoteControl/status/changed" && isObject(message.params)) {
    // The status only. Installation and environment ids are not recorded.
    report.set("remoteControl", String(message.params.status).slice(0, 40))
  }
  if (method === "warning" && isObject(message.params)) {
    // Codex's own warning text, not the agent's.
    codexWarnings.push(String(message.params.message).slice(0, 300))
    report.set("warnings", codexWarnings)
  }
  if (method === "configWarning" && isObject(message.params)) {
    warnings.push(String(message.params.summary).slice(0, 300))
    report.set("configWarnings", warnings)
  }
  if (reviewerReads && id !== undefined && isReviewerRead(method, params)) {
    report.count("reviewer-read-accepted")
    return void write({ id, result: { decision: "accept" } })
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
const listServers = async (thread: string): Promise<ReadonlyArray<ServerStatus>> => {
  const out: Array<ServerStatus> = []
  let cursor: string | null = null
  for (let page = 0; page < 50; page++) {
    const result: Json = await request("mcpServerStatus/list", {
      threadId: thread,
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
    "features.shell_snapshot",
    "features.code_mode_host",
    "features.computer_use",
    "features.browser_use",
    "features.in_app_browser",
    "notify",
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
  // `c3code init` names this folder but does not make it.
  mkdirSync(args["home-root"], { recursive: true, mode: 0o700 })
  const home = mkdtempSync(join(args["home-root"], "codex-"))
  const codexHome = auth === "subscription" ? args["codex-home"]! : join(home, "codex-home")
  if (auth === "api-key") mkdirSync(codexHome, { mode: 0o700 })
  mkdirSync(join(home, "tmp"), { mode: 0o700 })
  // M6 plan 2.6: a reviewer with tools still gets the read-only sandbox; only workers write.
  const worker = hello.access === "worker-tools" && hello.role !== "reviewer"
  // M8 finding 10: a reviewer with tools reads through the shell, still in the read-only sandbox.
  const reviewer = hello.access === "worker-tools" && hello.role === "reviewer"
  reviewerReads = reviewer
  // Codex ignores the worker's rules unless its folder is trusted (agents/codexConfig.ts).
  const trustFolders = worker ? [process.cwd(), realpathSync(process.cwd())] : []
  if (!shared) {
    const toml = worker
      ? workerConfigToml(args.model, auth) + trustToml(trustFolders)
      : reviewer
        ? reviewerConfigToml(args.model, auth)
        : configToml(args.model, auth)
    writeFileSync(join(codexHome, "config.toml"), toml, { mode: 0o600 })
  }
  if (worker) {
    // Before Codex starts, so the thread loads them and the sandbox protects them.
    const rulesDir = join(process.cwd(), WORKER_RULES_DIR)
    mkdirSync(rulesDir, { recursive: true })
    writeFileSync(join(rulesDir, WORKER_RULES_FILE), WORKER_RULES)
    writeFileSync(join(rulesDir, ".gitignore"), "*\n")
    report.set("rulesFile", join(rulesDir, WORKER_RULES_FILE))
    report.set("rulesLoadedFrom", [])
    report.set("rulesDisabled", false)
    // Rules that came with the repository: they could let commands run without asking.
    report.set(
      "otherRules",
      readdirSync(rulesDir).filter((f) => f.endsWith(".rules") && f !== WORKER_RULES_FILE),
    )
  }
  const cliArgs = [
    "app-server",
    ...(shared
      ? [...sharedOverrides(args.model, worker, reviewer), ...(worker ? [trustOverride(trustFolders)] : [])].flatMap(
          (o) => ["-c", o],
        )
      : []),
  ]
  report.set("access", hello.access)
  // The user's shell environment, as C3Code gave it to this bridge, without the variables
  // C3Code keeps for itself (src/infra/shellEnv.ts). What follows replaces the rest.
  const base = agentBaseEnv(process.env)
  const env: Record<string, string> = {
    ...base.env,
    PATH: base.env.PATH ?? "/usr/bin:/bin",
    // Shared: the real home, so Codex finds the user's login wherever it keeps it.
    HOME: shared ? (base.env.HOME ?? homedir()) : home,
    CODEX_HOME: codexHome,
    TMPDIR: join(home, "tmp"),
    ...(auth === "api-key" && hello.secret !== null ? { [KEY_NAME]: hello.secret } : {}),
    [MARKER]: launchId,
    ...proxyEnv(base.env),
    // A worker's Codex says which rules files its thread loaded (R0 checks C3Code's were).
    ...(worker ? { RUST_LOG: RULES_LOG } : {}),
  }
  report.set("proxy", proxySummary(env))
  report.set("envRemoved", base.removed)
  report.set("auth", auth)
  report.set("homeMode", shared ? "shared" : "own")
  report.set("spawn", { command: args.cli, args: cliArgs, envNames: Object.keys(env).toSorted() })
  // Same process group as this bridge, so C3Code's process checks find it.
  const proc = spawn(args.cli, cliArgs, { cwd: process.cwd(), env, stdio: ["pipe", "pipe", "pipe"] })
  child = proc
  let stderrBytes = 0
  // Codex's own error and warning lines (R2 pairing B failed twice in account/read with only
  // "workspace routing discovery failed" to go on). Other lines are counted, not kept.
  const stderrErrors: Array<string> = []
  const stderrLines = createInterface({ input: proc.stderr })
  proc.stderr.on("data", (chunk: Buffer) => {
    stderrBytes += chunk.length
    report.set("stderrBytes", stderrBytes)
  })
  const rulesFrom: Array<string> = []
  stderrLines.on("line", (line) => {
    if (worker && line.includes(RULES_DISABLED)) report.set("rulesDisabled", true)
    const from = worker ? rulesLoadedFrom(line) : null
    if (from !== null && !rulesFrom.includes(from) && rulesFrom.length < 20) {
      rulesFrom.push(from)
      report.set("rulesLoadedFrom", rulesFrom)
    }
    const kept = cliErrorLine(line)
    if (kept === null || stderrErrors.length >= 20) return
    stderrErrors.push(kept)
    report.set("stderrErrors", stderrErrors)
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

  // M5: these no longer wait for each other (Orca's way; M1 report 10.4). `account/read`
  // reaches OpenAI and can take many seconds behind a proxy, so it runs while the thread
  // starts; the agent is reported ready only after it has an answer. `plugin/installed`
  // runs alongside `config/read`, but `thread/start` still waits for it: the plugins must
  // be off in the thread's settings, or starting the thread would start their MCP servers.
  const accountRead = requestWithRetry("account/read", { refreshToken: false }).then((account) => {
    const info = isObject(account.account) ? account.account : {}
    // The type and plan only. The account's email is never recorded.
    report.set("account", {
      type: info.type ?? null,
      planType: typeof info.planType === "string" ? info.planType : null,
      requiresOpenaiAuth: account.requiresOpenaiAuth ?? null,
    })
    report.set("accountReadAt", Date.now())
  })
  // Awaited below; this only stops an early failure from counting as unhandled.
  accountRead.catch(() => undefined)
  // M8 (M5 deviation 3.2): when `plugin/installed` starts and answers, against `thread/start`.
  if (shared) report.set("pluginsStartAt", Date.now())
  const pluginsRead = shared
    ? enabledPlugins().then((plugins) => {
        report.set("pluginsDoneAt", Date.now())
        return plugins
      })
    : Promise.resolve<ReadonlyArray<string>>([])
  pluginsRead.catch(() => undefined)

  const config = await request("config/read", { includeLayers: false, cwd: process.cwd() })
  const settings = isObject(config.config) ? pick(config.config) : null
  report.set("config", settings)
  // The user's own MCP servers and plugins stay configured but are off for this
  // thread. They are found without starting them: listing MCP status before a thread
  // starts every server (seen in the third real R0, including ssh connections).
  const disabledNames = shared ? (settings?.mcpServers ?? []).filter((name) => name !== SERVER) : []
  const disabledPlugins = await pluginsRead
  const off = disableServers(disabledNames, disabledPlugins)
  report.set("disabledServers", disabledNames)
  report.set("disabledPlugins", disabledPlugins)
  if (off.unaddressable.length > 0) report.set("serversNotDisabled", off.unaddressable)

  report.set("threadStartAt", Date.now())
  const thread = await requestWithRetry("thread/start", {
    cwd: process.cwd(),
    ...(hello.instructions === null ? {} : { developerInstructions: hello.instructions }),
    model: args.model,
    // A reviewer asks too (finding 10): its requests are refused, so commands that are not
    // known reads never run, rather than run in the sandbox and stop the team.
    approvalPolicy: worker || reviewer ? WORKER_THREAD_POLICY : "on-request",
    // Only the user approves. Any automatic reviewer stops the team (src/runtime/chat/realAdapters.ts).
    approvalsReviewer: "user",
    sandbox: worker ? "workspace-write" : "read-only",
    serviceName: "c3code-m1",
    ...(shared ? { ephemeral: true } : {}),
    config: {
      ...off.config,
      [`mcp_servers.${SERVER}`]: {
        url: hello.mcpUrl,
        http_headers: { Authorization: `Bearer ${hello.token}` },
        // C3Code's own tools run without asking. Every other request reaches C3Code, which denies it.
        default_tools_approval_mode: "approve",
      },
    },
  })
  const created = isObject(thread.thread) ? thread.thread : {}
  threadId = typeof created.id === "string" ? created.id : ""
  report.set("instructions", hello.instructions === null ? "none" : "c3code")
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
  // Not ready until the account has been read (a failure here fails the start).
  await accountRead
  report.set("readyAt", Date.now())
  report.set("ready", { connected, startupStatus: startup.get(SERVER) ?? null, otherServers: others })
  report.write()
  isReady = connected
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
      const turn = parseTurn(value)
      // C3Code sends a turn only to a ready agent. Anything else is a fault in C3Code.
      if (turn === null || !isReady) {
        report.error("turn", turn === null ? "a turn that could not be read" : "a turn before ready")
        return void exit(3)
      }
      report.count("turn")
      // The reply comes back with this id and goes to C3Code, which matches it to the turn.
      return void write({
        id: turn.turnId,
        method: "turn/start",
        params: { threadId, input: [{ type: "text", text: turn.text, text_elements: [] }] },
      })
    }
    report.count("unknown-from-c3code")
  },
  () => void exit(0),
)

// Tests pass --max-life-ms so a test run that went wrong cannot leave a bridge behind. A real
// team has no limit: the lead lives as long as the team, and the bridge already ends when
// C3Code closes its input (M8: a fixed 10 minutes interrupted longer teams).
if (args["max-life-ms"] !== undefined) {
  const ms = Number(args["max-life-ms"])
  if (!Number.isInteger(ms) || ms <= 0) throw new Error(`bad --max-life-ms ${args["max-life-ms"]}`)
  setTimeout(() => void exit(9), ms).unref()
}
