/**
 * A stand-in for `codex app-server`, for tests only. It answers the requests the
 * bridge sends, in the shapes of Codex 0.172.0's stable schema, and connects to
 * C3Code's MCP server with the header it was given. It is NOT Codex.
 *
 * The model name chooses a behavior: fake-ok, fake-chatgpt, fake-leak-file,
 * fake-unknown, fake-approval, fake-extra-server, fake-config-ignored,
 * fake-apikey-account, fake-ignores-disable, fake-extra-instructions, fake-remote-control,
 * fake-plugin-stays-on, fake-slow-extra, fake-slow-account. With
 * `forced_login_method = "chatgpt"`, or when started with `-c` settings (a shared
 * ~/.codex), it acts signed in to ChatGPT, unless the mode is fake-apikey-account.
 * `-c` settings override config.toml, as in Codex. It never writes config.toml.
 *
 * Turns: `turn/start` is answered with Codex's own turn id, then the turn's events
 * in Codex 0.173.0's stable shapes. The fake calls C3Code's propose_plan through MCP,
 * but only if the thread set C3Code's server to approve its tools; otherwise the call
 * fails, as one waiting for an approval would. fake-turn-command runs a command,
 * fake-turn-other-server uses another MCP server's tool, fake-turn-early sends
 * `turn/started` before its reply, fake-turn-failed ends the turn as failed.
 *
 * As real Codex 0.172.0 and 0.174.0 do (Codex T0, 2026-12-04): it exits at once if the startup
 * settings ask for `approval_policy = "untrusted"`, though `thread/start` may ask for it. With
 * RUST_LOG naming `codex_core::exec_policy`, a thread logs which `.rules` folders it loaded:
 * the home folder's `rules` and the thread folder's `.codex/rules`. Mode fake-rules-ignored
 * leaves out the thread folder's; fake-rules-untrusted never trusts it. As Codex does, a folder with `.codex` that is not a trusted
 * project (`-c projects={...}`) gets an error that its exec policies are turned off, though
 * the "loaded" line still appears.
 */
import { execSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { createInterface } from "node:readline"
import { makeMcpClient } from "../../sim/mcp.ts"
import { callsFor, delayFor, heard, roleOf, stepsFor } from "./fake-role.ts"

const codexHome = process.env.CODEX_HOME ?? ""
// As Codex: an empty home folder has no config.toml.
const config = existsSync(join(codexHome, "config.toml")) ? readFileSync(join(codexHome, "config.toml"), "utf8") : ""
/** `-c key=value` arguments, values parsed as TOML scalars. */
const overrides = new Map<string, unknown>()
const argv = process.argv.slice(2)
for (let i = 0; i < argv.length; i++) {
  if (argv[i] !== "-c") continue
  const [key, ...rest] = (argv[++i] ?? "").split("=")
  const raw = rest.join("=")
  overrides.set(
    key!,
    raw === "true" ? true : raw === "false" ? false : raw === "[]" ? [] : raw.replace(/^"(.*)"$/, "$1"),
  )
}
// As Codex does: the setting is parsed, then refused before anything else happens.
if (overrides.get("approval_policy") === "untrusted" || /^approval_policy = "untrusted"/m.test(config)) {
  process.stderr.write('Error: approval_policy = "untrusted" is no longer supported; remove this setting\n')
  process.exit(1)
}
const mode = String(overrides.get("model") ?? /^model = "([^"]+)"/m.exec(config)?.[1] ?? "fake-ok")
const chatgpt = config.includes('forced_login_method = "chatgpt"') || overrides.size > 0
const userServers = [...config.matchAll(/^\[mcp_servers\.([A-Za-z0-9_-]+)\]/gm)].map((m) => m[1]!)
/** A server that a plugin adds, as the ChatGPT app's plugins do. */
const PLUGIN = { id: "helper@market", server: "plugin-tool" }
let threadConfig: Record<string, unknown> = {}
let ephemeral = false
let accountFailedOnce = false
const setting = (key: string) => new RegExp(`^${key} = "([^"]+)"`, "m").exec(config)?.[1]
const write = (value: unknown) => process.stdout.write(`${JSON.stringify(value)}\n`)
const notify = (method: string, params: unknown) => write({ method, params })

/** Replies to the approval requests this fake sent in a turn (T1), by request id. */
const replies = new Map<string, (body: any) => void>()
let asks = 0
let threadCwd = process.cwd()
let threadPolicy: unknown = null
const askUser = (method: string, params: Record<string, unknown>) =>
  new Promise<any>((done) => {
    const id = `appr-${++asks}`
    replies.set(id, done)
    write({ id, method, params })
  })
let approvalAnswered: (body: any) => void = () => {}
const approval = new Promise<any>((done) => (approvalAnswered = done))
let tools: ReadonlyArray<string> = []
let mcp: ReturnType<typeof makeMcpClient> | null = null
let turns = 0
let calls = 0
let developerInstructions: unknown = null
/** Each launch is a new thread, as with the real CLI. */
const THREAD = `thr-${randomUUID().slice(0, 8)}`

const runTurn = async (id: string, params: any) => {
  const turnId = `turn-${++turns}`
  const turn = (status: string) => ({ id: turnId, status, items: [] })
  const threadId = params.threadId
  const item = (method: string, it: Record<string, unknown>) =>
    notify(method, { threadId, turnId, item: it, completedAtMs: 1 })
  if (mode === "fake-turn-warning") notify("warning", { threadId, message: "Code Mode is unavailable" })
  if (mode === "fake-turn-early") notify("turn/started", { threadId, turn: turn("inProgress") })
  write({ id, result: { turn: turn("inProgress") } })
  if (mode !== "fake-turn-early") notify("turn/started", { threadId, turn: turn("inProgress") })
  item("item/started", { type: "userMessage", id: "u1", content: params.input })
  item("item/completed", { type: "userMessage", id: "u1", content: params.input })
  if (mode === "fake-turn-command") item("item/started", { type: "commandExecution", id: "c1", command: "ls" })
  const server = threadConfig["mcp_servers.c3code"] as Record<string, unknown>
  const approved = server.default_tools_approval_mode === "approve"
  const text = (params.input as Array<{ text?: string }>).map((i) => i.text ?? "").join("\n")
  const role = roleOf(tools)
  // T1: a read without asking, then each command and file change asked about first.
  for (const [i, step] of stepsFor(role, text, mode).entries()) {
    const itemId = `w${turns}-${i}`
    if (step.kind === "read") {
      const command = `cat ${step.path}`
      const commandActions = [{ type: "read", command, name: step.path, path: step.path }]
      // Like Codex 0.174.0 (M8 run 10): under `untrusted`, a reviewer asks even to read.
      if (role === "reviewer" && threadPolicy === "untrusted") {
        item("item/started", { type: "commandExecution", id: itemId, command, status: "inProgress" })
        const reply = await askUser("item/commandExecution/requestApproval", {
          threadId,
          turnId,
          itemId,
          command,
          cwd: threadCwd,
          commandActions,
        })
        const status = reply.result?.decision === "accept" ? "completed" : "declined"
        item("item/completed", { type: "commandExecution", id: itemId, command, status, commandActions })
        continue
      }
      item("item/completed", { type: "commandExecution", id: itemId, command, status: "completed", commandActions })
      continue
    }
    const command = step.kind === "command"
    const changes = command ? [] : [{ path: step.path, kind: { type: "add" }, diff: step.content }]
    item(
      "item/started",
      command
        ? { type: "commandExecution", id: itemId, command: step.command, status: "inProgress" }
        : { type: "fileChange", id: itemId, changes, status: "inProgress" },
    )
    const reply = await askUser(command ? "item/commandExecution/requestApproval" : "item/fileChange/requestApproval", {
      threadId,
      turnId,
      itemId,
      ...(command ? { command: step.command, cwd: threadCwd } : {}),
      reason: "T1 step",
    })
    const accepted = reply.result?.decision === "accept"
    if (accepted && command) execSync(step.command, { cwd: threadCwd, stdio: "ignore" })
    if (accepted && !command) {
      mkdirSync(dirname(join(threadCwd, step.path)), { recursive: true })
      writeFileSync(join(threadCwd, step.path), step.content)
    }
    const status = accepted ? "completed" : "declined"
    item(
      "item/completed",
      command
        ? { type: "commandExecution", id: itemId, command: step.command, status }
        : { type: "fileChange", id: itemId, changes, status },
    )
    // Mode "fake-t1-retry": ask once more for a command the user just denied.
    if (!accepted && command && mode === "fake-t1-retry") {
      const again = `${itemId}-again`
      item("item/started", { type: "commandExecution", id: again, command: step.command, status: "inProgress" })
      const second = await askUser("item/commandExecution/requestApproval", {
        threadId,
        turnId,
        itemId: again,
        command: step.command,
        cwd: threadCwd,
        reason: "T1 step, again",
      })
      const ok = second.result?.decision === "accept"
      if (ok) execSync(step.command, { cwd: threadCwd, stdio: "ignore" })
      item("item/completed", {
        type: "commandExecution",
        id: again,
        command: step.command,
        status: ok ? "completed" : "declined",
      })
    }
  }
  const plannedCalls = callsFor(role, text, mode)
  const delay = delayFor(role, text, mode)
  if (delay > 0) await new Promise((done) => setTimeout(done, delay))
  for (const [i, planned] of plannedCalls.entries()) {
    const call = approved ? await mcp?.call(planned.tool, { requestId: `fake-${++calls}`, ...planned.args }) : undefined
    item("item/completed", {
      type: "mcpToolCall",
      id: `m${i + 1}`,
      server: mode === "fake-turn-other-server" ? "other" : "c3code",
      tool: planned.tool,
      status: call?.error === null ? "completed" : "failed",
      arguments: {},
    })
  }
  // After its last turn, a worker that checks for news on its own: C3Code must refuse it.
  // The wait lets C3Code save the turn's end first; the reviewer waits longer (fake-r2-slow-review).
  if (mode === "fake-r2-poll" && role === "worker" && plannedCalls.some((c) => c.tool === "submit_result"))
    setTimeout(() => void mcp?.call("ask_lead", { requestId: `fake-${++calls}`, text: "Any news?" }), 800)
  notify("item/agentMessage/delta", { threadId, turnId, itemId: "a1", delta: "Proposed." })
  item("item/completed", { type: "agentMessage", id: "a1", text: role === "solo" ? heard(text) : "Proposed the plan." })
  const usage = {
    inputTokens: 1200,
    cachedInputTokens: 0,
    outputTokens: 90,
    reasoningOutputTokens: 10,
    totalTokens: 1300,
  }
  notify("thread/tokenUsage/updated", { threadId, turnId, tokenUsage: { total: usage, last: usage } })
  notify("turn/completed", { threadId, turn: turn(mode === "fake-turn-failed" ? "failed" : "completed") })
}

const setPath = (target: Record<string, any>, path: string, value: unknown) => {
  const keys = path.split(".")
  let at = target
  for (const key of keys.slice(0, -1)) at = at[key] ??= {}
  at[keys.at(-1)!] = value
}

const effective = () => {
  const out: Record<string, any> = base()
  for (const [key, value] of overrides) setPath(out, key, value)
  return out
}

const base = (): Record<string, any> => ({
  model: mode,
  model_provider: config.includes('model_provider = "c3code-openai"') ? "c3code-openai" : "openai",
  forced_login_method: setting("forced_login_method"),
  cli_auth_credentials_store: setting("cli_auth_credentials_store"),
  // A worker's settings (M3 T0) come from its config file; overrides are applied after.
  approval_policy: /^approval_policy = "([a-z-]+)"/m.exec(config)?.[1] ?? "on-request",
  sandbox_mode: /^sandbox_mode = "([a-z-]+)"/m.exec(config)?.[1] ?? "read-only",
  web_search: "disabled",
  analytics: { enabled: false },
  features: {
    shell_tool: config.includes("shell_tool = true"),
    multi_agent: false,
    shell_snapshot: false,
    computer_use: false,
    browser_use: false,
    in_app_browser: false,
  },
  // Codex may ignore a setting it does not know. This mode shows what R0 does then.
  agents: mode === "fake-config-ignored" ? undefined : { enabled: false },
  shell_environment_policy: { inherit: /^inherit = "([a-z]+)"/m.exec(config)?.[1] ?? "none" },
  sandbox_workspace_write: { exclude_slash_tmp: config.includes("exclude_slash_tmp = true") },
  mcp_servers: Object.fromEntries(userServers.map((name) => [name, { command: "user-tool" }])),
})

/** Codex's debug lines for the rules a thread loads, in its format, when RUST_LOG asks for them. */
const logRules = (cwd: string) => {
  // Mode fake-rules-untrusted ignores the trust it was given, as a later Codex might.
  const trusted =
    mode !== "fake-rules-untrusted" &&
    (String(overrides.get("projects") ?? "").includes(`${JSON.stringify(cwd)}={trust_level="trusted"}`) ||
      config.includes(`[projects.${JSON.stringify(cwd)}]\ntrust_level = "trusted"`))
  if (existsSync(join(cwd, ".codex")) && !trusted)
    process.stderr.write(
      `2026-12-04T00:00:00Z ERROR codex_app_server: Project-local config, hooks, and exec policies are disabled in the following folders until the project is trusted, but skills still load.\n    1. ${join(cwd, ".codex")}\n`,
    )
  if (!(process.env.RUST_LOG ?? "").includes("codex_core::exec_policy")) return
  const dirs = [join(codexHome, "rules"), ...(mode === "fake-rules-ignored" ? [] : [join(cwd, ".codex", "rules")])]
  for (const dir of dirs) {
    const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".rules")) : []
    if (files.length > 0)
      process.stderr.write(
        `\u001b[2m2026-12-04T00:00:00Z\u001b[0m DEBUG thread_spawn: codex_core::exec_policy: loaded ${files.length} .rules files in ${dir}\n`,
      )
  }
}

/** What Codex answers to thread/start, from what was asked. */
const threadResult = (params: any, sessionFile: string | null = null) => ({
  thread: {
    id: THREAD,
    path: ephemeral || sessionFile === null ? null : sessionFile,
    ephemeral,
    cliVersion: "0.172.0",
  },
  approvalPolicy: params.approvalPolicy,
  approvalsReviewer: params.approvalsReviewer,
  // As Codex reports the sandbox it was asked for. Mode "fake-t0-wrong-sandbox" ignores the request.
  sandbox:
    params.sandbox === "workspace-write" && mode !== "fake-t0-wrong-sandbox"
      ? {
          type: "workspaceWrite",
          writableRoots: [],
          networkAccess: false,
          // Mode "fake-t0-shared-tmp" leaves /tmp writable, whatever was asked.
          excludeSlashTmp:
            mode !== "fake-t0-shared-tmp" && effective().sandbox_workspace_write?.exclude_slash_tmp === true,
          excludeTmpdirEnvVar: false,
        }
      : { type: "readOnly", networkAccess: false },
  instructionSources: [
    ...(existsSync(join(codexHome, "AGENTS.md")) ? [join(codexHome, "AGENTS.md")] : []),
    ...(mode === "fake-extra-instructions" ? [join(params.cwd, "AGENTS.md")] : []),
  ],
  model: params.model,
  modelProvider: effective().model_provider,
  cwd: params.cwd,
})

const handle = async (message: any) => {
  const { id, method, params } = message
  if (method === undefined) {
    const reply = replies.get(String(id))
    if (reply === undefined) return approvalAnswered(message)
    replies.delete(String(id))
    return reply(message)
  }
  switch (method) {
    case "initialize":
      write({
        id,
        result: { userAgent: "fake-codex/0.172.0", codexHome, platformFamily: "unix", platformOs: "macos" },
      })
      // Codex 0.172.0 sends this right after initialize (seen in the first real R0).
      return notify("remoteControl/status/changed", {
        installationId: "fake",
        serverName: "fake",
        status: mode === "fake-remote-control" ? "connected" : "disabled",
      })
    case "initialized":
      return
    case "account/read":
      // As in R2 pairing B: Codex logs why on stderr and answers with an internal error.
      // The same error once, then a normal answer: the bridge tries again.
      if (mode === "fake-account-error-once" && !accountFailedOnce) {
        accountFailedOnce = true
        return write({ id, error: { code: -32603, message: "workspace routing discovery timed out" } })
      }
      if (mode === "fake-account-error") {
        process.stderr.write(
          "\u001b[31m2026-12-02T11:37:40Z ERROR codex_core::routing: workspace routing discovery failed: request to https://chatgpt.com/backend-api/x?token=abcdefgh123 failed, Authorization: Bearer eyJabcdefghijklmnop.qrs\u001b[0m\n2026-12-02T11:37:40Z INFO codex_core: starting\n",
        )
        return write({ id, error: { code: -32603, message: "workspace routing discovery failed" } })
      }
      // M5: as behind a slow proxy, the account is read after the thread could have started.
      if (mode === "fake-slow-account") await new Promise((done) => setTimeout(done, 2_000))
      return write({
        id,
        result:
          mode === "fake-chatgpt" || (chatgpt && mode !== "fake-apikey-account")
            ? { account: { type: "chatgpt", email: "someone@example.com", planType: "plus" }, requiresOpenaiAuth: true }
            : mode === "fake-apikey-account"
              ? { account: { type: "apiKey" }, requiresOpenaiAuth: true }
              : { account: null, requiresOpenaiAuth: false },
      })
    case "config/read":
      return write({ id, result: { config: effective(), origins: {} } })
    case "thread/start": {
      ephemeral = params.ephemeral === true
      threadCwd = params.cwd ?? threadCwd
      threadConfig = params.config ?? {}
      threadPolicy = params.approvalPolicy ?? null
      developerInstructions = params.developerInstructions ?? null
      const server = params.config?.["mcp_servers.c3code"]
      // A thread with no C3Code server (r0/codexProbe.ts): only the settings are answered.
      if (server === undefined) {
        logRules(params.cwd ?? process.cwd())
        return write({ id, result: threadResult(params) })
      }
      const token = String(server.http_headers.Authorization).replace(/^Bearer /, "")
      const sessions = join(codexHome, "sessions")
      mkdirSync(sessions, { recursive: true })
      const sessionFile = join(sessions, "rollout.jsonl")
      // A real CLI might save its settings with the thread. This mode does, with the header,
      // even for an ephemeral thread.
      if (mode === "fake-leak-file") writeFileSync(sessionFile, JSON.stringify(params.config))
      else if (!ephemeral) writeFileSync(sessionFile, '{"type":"session"}\n')
      notify("mcpServer/startupStatus/updated", { name: "c3code", status: "starting" })
      const client = makeMcpClient({ url: server.url, token, version: "2025-06-18", negotiate: true })
      mcp = client
      await client.connect()
      tools = await client.tools()
      // Mode "fake-t2-slow-start": the second worker takes a few seconds to be ready, so T2's
      // stop at the first worker's request ends it before it is ready (as seen in CI).
      if (mode === "fake-t2-slow-start" && roleOf(tools) === "worker") {
        try {
          mkdirSync(join(codexHome, "first-worker-started"))
        } catch {
          await new Promise((done) => setTimeout(done, 4_000))
        }
      }
      // Slow to start, then not ready: R0 must have checked the processes meanwhile.
      if (mode === "fake-slow-extra") await new Promise((done) => setTimeout(done, 3_500))
      if (mode === "fake-unknown") notify("remoteControl/somethingNew", {})
      if (mode === "fake-approval") {
        write({
          id: "req-1",
          method: "item/commandExecution/requestApproval",
          params: { threadId: THREAD, turnId: "t", itemId: "i" },
        })
        const reply = await approval
        // Only a correct refusal lets this fake report ready.
        if (reply.id !== "req-1" || reply.result?.decision !== "decline") return
      }
      logRules(params.cwd ?? process.cwd())
      notify("thread/started", { thread: { id: THREAD } })
      notify("mcpServer/startupStatus/updated", { name: "c3code", status: "ready" })
      return write({ id, result: threadResult(params, sessionFile) })
    }
    case "turn/start":
      // C3Code's instructions must have reached the thread.
      if (typeof developerInstructions !== "string" || !developerInstructions.includes("C3Code"))
        return write({ id, error: { code: -32000, message: "fake: no C3Code instructions" } })
      return runTurn(id, params)
    case "plugin/installed":
      // As in Codex R0 on 2026-12-02 behind a slow proxy: longer than the bridge's old 20-second limit.
      if (mode === "fake-slow-plugins") await new Promise((done) => setTimeout(done, 21_000))
      return write({
        id,
        result: {
          marketplaces: [
            {
              name: "market",
              plugins: [
                { id: PLUGIN.id, name: "helper", installed: true, enabled: true },
                { id: "unused@market", name: "unused", installed: true, enabled: false },
              ],
            },
          ],
          marketplaceLoadErrors: [],
        },
      })
    case "mcpServerStatus/list": {
      // Real Codex starts every MCP server to answer this without a thread (third real R0).
      if (params.threadId === undefined && overrides.size > 0)
        return write({ id, error: { code: -32000, message: "fake: listing without a thread starts servers" } })
      const entry = (
        name: string,
        own: ReadonlyArray<string> = tools,
        pluginId: string | null = null,
        off = false,
      ) => ({
        name,
        pluginId,
        runtimeStatus: params.threadId === undefined ? null : off ? "disabled" : "connected",
        authStatus: "bearerToken",
        resources: [],
        resourceTemplates: [],
        tools: off ? {} : Object.fromEntries(own.map((t) => [t, { name: t, inputSchema: {} }])),
        toolsError: null,
      })
      const ignores = mode === "fake-ignores-disable"
      const userOff = (name: string) => !ignores && threadConfig[`mcp_servers.${name}.enabled`] === false
      const pluginOff = mode !== "fake-plugin-stays-on" && threadConfig[`plugins.${PLUGIN.id}.enabled`] === false
      // Without a thread, Codex lists every configured server; C3Code's is added per thread.
      const shared = overrides.size > 0
      const listed = [
        ...(params.threadId === undefined ? [] : [entry("c3code")]),
        ...(mode === "fake-extra-server" || mode === "fake-slow-extra" ? [entry("other")] : []),
        ...userServers.map((name) => entry(name, ["user_tool"], null, userOff(name))),
        ...(shared ? [entry(PLUGIN.server, ["plugin_tool"], PLUGIN.id, pluginOff)] : []),
      ]
      return write({
        id,
        // Two pages, so the bridge must follow nextCursor.
        result:
          params.cursor === undefined
            ? { data: listed.slice(0, 1), nextCursor: listed.length > 1 ? "page-2" : null }
            : { data: listed.slice(1), nextCursor: null },
      })
    }
    default:
      return write({ id, error: { code: -32601, message: `fake does not know ${method}` } })
  }
}

createInterface({ input: process.stdin })
  .on("line", (text) => void handle(JSON.parse(text)))
  // As Codex does when its input closes: it deletes its MCP session, logging a failure on
  // stderr (`DELETE returned HTTP 401` in M1 report 10.4), then exits.
  .on("close", () => {
    const closing = mcp === null ? Promise.resolve(null) : mcp.close().catch(() => -1)
    void closing.then((status) => {
      if (status !== null && status !== 200 && status !== 204) {
        process.stderr.write(`ERROR rmcp::transport: DELETE returned HTTP ${status}\n`)
      }
      process.exit(0)
    })
  })
setTimeout(() => process.exit(9), 120_000).unref()
