/**
 * Runs the user's installed Codex as `codex app-server`, one per agent.
 *
 *   node codex-bridge.ts --cli <codex program> --model <id> --home-root <dir> [--report <file>]
 *
 * R0 STAGE: it starts Codex, opens a thread with C3Code's MCP server and reports
 * ready. It never starts a turn. A turn from C3Code stops it, because turns come in R1.
 *
 * Only the stable app-server API is used (no `experimentalApi`). The settings live
 * in a new, empty CODEX_HOME. The C3Code credential goes only in the `thread/start`
 * request over stdio; the API key only in Codex's environment, named by `env_key`.
 */
import { type ChildProcess, spawn } from "node:child_process"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { configToml, KEY_NAME } from "./codexConfig.ts"
import {
  type BridgeHello,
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
const args = readArgs(process.argv.slice(2), ["cli", "model", "home-root"], ["report"])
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
  if (method === "configWarning" && isObject(message.params)) {
    warnings.push(String(message.params.summary).slice(0, 300))
    report.set("configWarnings", warnings)
  }
  // C3Code decides about everything else, including every request for approval.
  send({ kind: "rpc", message })
}

/** Only the settings R0 checks. Values are copied, never whole layers or origins. */
const pick = (config: Json) => {
  const get = (path: string) =>
    path.split(".").reduce<unknown>((value, key) => (isObject(value) ? value[key] : undefined), config)
  const keys = [
    "model",
    "model_provider",
    "approval_policy",
    "approvals_reviewer",
    "sandbox_mode",
    "web_search",
    "analytics.enabled",
    "features.shell_tool",
    "features.multi_agent",
    "agents.enabled",
    "shell_environment_policy.inherit",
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
  if (hello.secret === null) throw new Error("no API key was given")
  if (hello.resume !== null) throw new Error("resuming is not supported in R0")
  const home = mkdtempSync(join(args["home-root"], "codex-"))
  const codexHome = join(home, "codex-home")
  mkdirSync(codexHome, { mode: 0o700 })
  mkdirSync(join(home, "tmp"), { mode: 0o700 })
  writeFileSync(join(codexHome, "config.toml"), configToml(args.model), { mode: 0o600 })
  const env: Record<string, string> = {
    PATH: "/usr/bin:/bin",
    HOME: home,
    CODEX_HOME: codexHome,
    TMPDIR: join(home, "tmp"),
    [KEY_NAME]: hello.secret,
    [MARKER]: launchId,
  }
  report.set("spawn", { command: args.cli, args: ["app-server"], envNames: Object.keys(env).toSorted() })
  // Same process group as this bridge, so C3Code's process checks find it.
  const proc = spawn(args.cli, ["app-server"], { cwd: process.cwd(), env, stdio: ["pipe", "pipe", "pipe"] })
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
  const kind = isObject(account.account) ? account.account.type : null
  report.set("account", { type: kind ?? null, requiresOpenaiAuth: account.requiresOpenaiAuth ?? null })

  const config = await request("config/read", { includeLayers: false, cwd: process.cwd() })
  report.set("config", isObject(config.config) ? pick(config.config) : null)

  const thread = await request("thread/start", {
    cwd: process.cwd(),
    model: args.model,
    approvalPolicy: "on-request",
    approvalsReviewer: "user",
    sandbox: "read-only",
    serviceName: "c3code-m1",
    config: {
      [`mcp_servers.${SERVER}`]: { url: hello.mcpUrl, http_headers: { Authorization: `Bearer ${hello.token}` } },
    },
  })
  const info = isObject(thread.thread) ? thread.thread : {}
  const threadId = typeof info.id === "string" ? info.id : ""
  report.set("thread", {
    approvalPolicy: thread.approvalPolicy ?? null,
    approvalsReviewer: thread.approvalsReviewer ?? null,
    sandbox: thread.sandbox ?? null,
    instructionSources: thread.instructionSources ?? null,
    model: thread.model ?? null,
    modelProvider: thread.modelProvider ?? null,
    ephemeral: info.ephemeral ?? null,
    hasSessionFile: typeof info.path === "string",
    cliVersion: info.cliVersion ?? null,
  })
  if (typeof info.path === "string") report.set("sessionFile", info.path)

  const deadline = Date.now() + READY_LIMIT_MS
  while (startup.get(SERVER) !== "ready" && startup.get(SERVER) !== "failed" && Date.now() < deadline) await pause(200)
  const status = await request("mcpServerStatus/list", { threadId })
  const servers = Array.isArray(status.data) ? status.data.filter(isObject) : []
  const listed = servers.map((s) => ({
    name: s.name,
    tools: isObject(s.tools) ? Object.values(s.tools).map((t) => (isObject(t) ? t.name : null)) : [],
    toolsError: s.toolsError === null || s.toolsError === undefined ? null : "present",
  }))
  report.set("mcpServers", listed)
  const ours = listed.find((s) => s.name === SERVER)
  const others = listed.filter((s) => s.name !== SERVER).map((s) => String(s.name))
  // Another MCP server would give the agent tools C3Code does not control.
  const connected =
    startup.get(SERVER) === "ready" && ours !== undefined && ours.toolsError === null && others.length === 0
  const tools = (ours?.tools ?? []).filter((t): t is string => typeof t === "string")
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
