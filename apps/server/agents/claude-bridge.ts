/**
 * Runs the user's installed Claude Code through the Claude Agent SDK, for one agent.
 *
 *   node claude-bridge.ts --cli <claude program> --model <id> --home-root <dir>
 *     [--auth api-key|subscription] [--home-mode own|shared --user-home <dir>] [--report <file>] [--max-life-ms <ms>]
 *
 * It starts Claude Code, connects C3Code's MCP server and reports ready. Each turn
 * from C3Code goes in as one user message whose uuid is C3Code's turn id, so Claude
 * Code's replies to it can be matched (`user_message_uuid`). An agent that works on files
 * gets Claude Code's own system prompt, then C3Code's instructions and the project's
 * (projectRules.ts). For one without file tools, C3Code's instructions replace it. Neither a turn nor a session has a limit on
 * model calls or cost: real tasks need many. An agent that does not stop is stopped by
 * C3Code's work limit (packages/core/src/workLimit.ts).
 *
 * Isolation: no built-in tools (`tools: []`), no settings files, only C3Code's MCP
 * server, no saved session, and a new empty HOME and CLAUDE_CONFIG_DIR. The
 * credential reaches Claude Code only through its environment: the API key as
 * ANTHROPIC_API_KEY, or for a subscription the token from `claude setup-token` as
 * CLAUDE_CODE_OAUTH_TOKEN.
 *
 * `--home-mode shared` (subscription only) uses the user's existing Claude login, as
 * T3 Code and Orca do: the real HOME, no CLAUDE_CONFIG_DIR and no credential in the
 * environment. HOME must stay real, because on macOS changing it hides the login
 * kept in the Keychain, and USER must be set, because Claude Code looks the login up
 * under that account name. Settings files are still not loaded (`settingSources: []`),
 * and nothing is written to ~/.claude by this bridge.
 */
import type { Options, Query, SDKUserMessage, SpawnOptions } from "@anthropic-ai/claude-agent-sdk"
import { spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs"
import { userInfo } from "node:os"
import { dirname, join } from "node:path"
import { proxyEnv, proxySummary } from "../src/infra/proxy.ts"
import { agentBaseEnv } from "../src/infra/shellEnv.ts"
import { fileURLToPath } from "node:url"
import { toolsForRole } from "@c3code/core"
import { WORKER_ASK_TOOLS, WORKER_TOOLS, WORKER_WEB_TOOLS } from "../src/runtime/chat/adapterKit.ts"
import type { Role } from "@c3code/contracts"
import {
  type BridgeHello,
  type BridgeTurn,
  isAuth,
  makeReport,
  MARKER,
  parseHello,
  parseTurn,
  pause,
  readArgs,
  readStdin,
  send,
} from "./common.ts"
import { projectRules } from "./projectRules.ts"

const SERVER = "c3code"
const READY_LIMIT_MS = 40_000
/**
 * Plugins built into Claude Code 2.1.333 that it turns on by itself, and C3Code turns
 * off (Claude R1 run 2): agents-md adds AGENTS.md to the model's instructions
 * (projectRules.ts does that),
 * plugin-authoring adds a skill, verbs changes the spinner. Its built-in privacy plugin,
 * which only refuses to send the account's email address, stays on.
 */
export const BUILTIN_PLUGINS_OFF = ["cc-plugin-agents-md", "cc-plugin-plugin-authoring", "cc-plugin-verbs"]
const pluginSettings = {
  enabledPlugins: Object.fromEntries(BUILTIN_PLUGINS_OFF.map((name) => [`${name}@builtin`, false])),
}
/**
 * A worker's settings: Claude Code must ask before every command, file change and use of the web. Without the
 * ask rule it runs commands it judges read-only (ls, cat) without asking (T2 Codex lead run 1,
 * 2026-12-05: a Bash result came with no request, and the team faulted; probe the same day:
 * `ls` ran unasked by default and was asked about with the rule).
 */
export const workerSettings = {
  ...pluginSettings,
  permissions: { ask: [...WORKER_ASK_TOOLS] },
}
const args = readArgs(
  process.argv.slice(2),
  ["cli", "model", "home-root"],
  ["report", "sdk", "auth", "home-mode", "user-home", "max-life-ms"],
)
const auth = args.auth ?? "api-key"
if (!isAuth(auth)) throw new Error(`unknown --auth ${auth}`)
const shared = args["home-mode"] === "shared"
if (shared && (auth !== "subscription" || args["user-home"] === undefined))
  throw new Error("the shared home needs --auth subscription and --user-home")
/** The API key ranks above the token, so only one of them is ever set. */
const CREDENTIAL = auth === "api-key" ? "ANTHROPIC_API_KEY" : "CLAUDE_CODE_OAUTH_TOKEN"
const report = makeReport(args.report)
const launchId = process.env[MARKER] ?? ""

type Sdk = { readonly query: (params: { prompt: AsyncIterable<SDKUserMessage>; options?: Options }) => Query }
/** `--sdk` replaces the SDK with a test double. R0 never sets it. */
const sdk = (await import(args.sdk ?? "@anthropic-ai/claude-agent-sdk")) as Sdk

let query: Query | null = null
let sessionId = ""
let isReady = false
/** Turns waiting for Claude Code to read them, and its wait for the next one. */
const queued: Array<SDKUserMessage> = []
let wake: (() => void) | null = null
let inputClosed = false
const finishInput = () => {
  inputClosed = true
  wake?.()
}
/** The input stays open until C3Code closes the bridge. */
const prompt: AsyncIterable<SDKUserMessage> = {
  [Symbol.asyncIterator]: () => ({
    next: async (): Promise<IteratorResult<SDKUserMessage>> => {
      // Woken only by a new turn or by closing, so one wait is enough.
      if (queued.length === 0 && !inputClosed) await new Promise<void>((done) => (wake = done))
      wake = null
      const next = queued.shift()
      return next === undefined ? { done: true, value: undefined } : { done: false, value: next }
    },
  }),
}

const sendTurn = (turn: BridgeTurn) => {
  report.count("turn")
  queued.push({
    type: "user",
    message: { role: "user", content: turn.text },
    parent_tool_use_id: null,
    uuid: turn.turnId as SDKUserMessage["uuid"] & string,
    session_id: sessionId,
  })
  wake?.()
}

/** Per turn: how it ended and what it used. No text is recorded. */
const turns: Array<Record<string, unknown>> = []
const recordResult = (message: Record<string, unknown>) => {
  turns.push({
    turnId: message.user_message_uuid ?? null,
    subtype: message.subtype ?? null,
    isError: message.is_error ?? null,
    numTurns: message.num_turns ?? null,
    durationMs: message.duration_ms ?? null,
    estimatedCostUsd: message.total_cost_usd ?? null,
    usage: message.usage ?? null,
    modelUsage: message.modelUsage ?? null,
    permissionDenials: Array.isArray(message.permission_denials) ? message.permission_denials.length : null,
    // Claude Code's own error text, only when the turn failed (R2 pairing A run 2 had none recorded).
    errorText:
      message.is_error === true
        ? String(Array.isArray(message.errors) ? message.errors.join("; ") : (message.result ?? "")).slice(0, 300)
        : null,
  })
  report.set("turns", turns)
}

/** Each time Claude Code retries the Anthropic API: the attempt, the HTTP status and the kind of error. */
const apiRetries: Array<Record<string, unknown>> = []
export const retryRecord = (message: Record<string, unknown>) => ({
  attempt: message.attempt ?? null,
  maxRetries: message.max_retries ?? null,
  delayMs: message.retry_delay_ms ?? null,
  status: message.error_status ?? null,
  error: typeof message.error === "string" ? message.error : null,
  noResponse: message.no_response ?? null,
})
/** A permission answer from C3Code. */
interface PermissionAnswer {
  readonly behavior: "allow" | "deny"
  readonly message: string | null
  readonly interrupt: boolean
}
/** Pending tool permission requests, answered only after C3Code saved its decision. */
const permissions = new Map<string, (answer: PermissionAnswer) => void>()
const DENY: PermissionAnswer = { behavior: "deny", message: null, interrupt: false }

const exit = async (code: number) => {
  // Nothing waiting may be allowed once C3Code has gone.
  for (const answer of permissions.values()) answer({ ...DENY, message: "The team was stopped.", interrupt: true })
  permissions.clear()
  finishInput()
  try {
    query?.close()
  } catch (error) {
    report.error("close", error)
  }
  report.write()
  await pause(300)
  process.exit(code)
}

/**
 * The installed SDK's version. The package does not export `./package.json`, so it is
 * read next to the package's entry file. Read in tests too, so a test catches a break here.
 */
const sdkVersion = () => {
  const entry = fileURLToPath(import.meta.resolve("@anthropic-ai/claude-agent-sdk"))
  const { version } = JSON.parse(readFileSync(join(dirname(entry), "package.json"), "utf8")) as { version: string }
  return args.sdk === undefined ? version : `test double; installed ${version}`
}

const start = async (hello: BridgeHello) => {
  report.hide(hello.token)
  report.hide(hello.secret)
  if (!shared && hello.secret === null) throw new Error(`no credential was given for ${CREDENTIAL}`)
  if (hello.resume !== null) throw new Error("resuming is not supported in R0")
  // `c3code init` names this folder but does not make it.
  mkdirSync(args["home-root"], { recursive: true, mode: 0o700 })
  const home = mkdtempSync(join(args["home-root"], "claude-"))
  mkdirSync(join(home, "tmp"), { mode: 0o700 })
  // The user's shell environment, as C3Code gave it to this bridge, without the variables
  // C3Code keeps for itself (src/infra/shellEnv.ts). What follows replaces the rest.
  const base = agentBaseEnv(process.env)
  // With an API key, no user name either: Claude Code would look for a Keychain login under it.
  const dropped = shared ? [] : ["USER", "LOGNAME"].filter((name) => name in base.env)
  const env: Record<string, string> = {
    ...Object.fromEntries(Object.entries(base.env).filter(([name]) => !dropped.includes(name))),
    PATH: base.env.PATH ?? "/usr/bin:/bin",
    TMPDIR: join(home, "tmp"),
    // Claude Code keeps its own session files in /tmp/claude-<uid>/ whatever TMPDIR says (seen in
    // Claude T1 run 1, 2026-12-04); this variable moves them into the launch's own folder.
    CLAUDE_CODE_TMPDIR: join(home, "tmp"),
    ...(shared
      ? // Claude Code finds the Keychain login under the account named by USER (seen in Claude R0 run 2).
        { HOME: args["user-home"]!, USER: userInfo().username }
      : { HOME: home, CLAUDE_CONFIG_DIR: join(home, ".claude"), [CREDENTIAL]: hello.secret ?? "" }),
    [MARKER]: launchId,
    // From Claude Code's documentation. R0 records that they were passed, not that they work.
    DISABLE_AUTOUPDATER: "1",
    DISABLE_TELEMETRY: "1",
    DISABLE_ERROR_REPORTING: "1",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1",
    // Claude Code's own prompt has it keep notes in ~/.claude/projects, which are the user's.
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
    // Claude Code's own skills (Claude R1 run 2 listed 15). `skills: []` already hides them.
    CLAUDE_CODE_DISABLE_BUNDLED_SKILLS: "1",
    // strictMcpConfig already skips claude.ai connectors and plugin servers; this is a second guard.
    ENABLE_CLAUDEAI_MCP_SERVERS: "false",
    CLAUDE_AGENT_SDK_CLIENT_APP: "c3code-m1/0.0.0",
    ...proxyEnv(base.env),
  }
  report.set("proxy", proxySummary(env))
  report.set("envRemoved", [...base.removed, ...dropped].toSorted())
  sessionId = randomUUID()
  report.set("sdkVersion", sdkVersion())
  // M3: a worker gets its own tools, and Claude Code asks about each use that needs it.
  // A reviewer has no web: C3Code refuses all its requests.
  const builtinTools =
    hello.access !== "worker-tools"
      ? []
      : WORKER_TOOLS.filter((name) => hello.role !== "reviewer" || !WORKER_WEB_TOOLS.includes(name))
  // M6 plan 2.6: a reviewer reads only. Plan mode, and C3Code refuses its requests anyway.
  const permissionMode = hello.role === "reviewer" ? "plan" : "default"
  const ownTools = new Set(toolsForRole(hello.role as Role).map((name) => `mcp__${SERVER}__${name}`))
  const rules = hello.access === "worker-tools" ? projectRules(process.cwd()) : null
  const systemPrompt: Options["systemPrompt"] =
    rules === null
      ? (hello.instructions ?? undefined)
      : {
          type: "preset",
          preset: "claude_code",
          append: [hello.instructions, rules.text].filter((text) => text !== null).join("\n\n"),
        }
  const flagSettings = hello.access === "worker-tools" ? workerSettings : pluginSettings
  report.set("settings", {
    auth,
    homeMode: shared ? "shared" : "own",
    access: hello.access,
    tools: builtinTools,
    permissionMode,
    settingSources: [],
    strictMcpConfig: true,
    persistSession: false,
    model: args.model,
    skills: [],
    settings: flagSettings,
    // Whose system prompt it has, and which of the project's files were added. Not the text.
    systemPrompt: rules !== null ? "claude-code+c3code" : hello.instructions === null ? "default" : "c3code",
    projectRules: rules === null ? null : { files: rules.files, outside: rules.outside },
    envNames: Object.keys(env).toSorted(),
  })

  const spawnCli = (options: SpawnOptions) => {
    const all = options.args.join(" ")
    report.set("spawn", {
      command: options.command,
      args: options.args.map(report.scrub),
      argsContainToken: all.includes(hello.token),
      argsContainKey: all.includes(hello.secret ?? "\u0000"),
      envNames: Object.keys(options.env).toSorted(),
    })
    // Same process group as this bridge, so C3Code's process checks find it.
    const child = spawn(options.command, options.args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ["pipe", "pipe", "pipe"],
      signal: options.signal,
    })
    let stderrBytes = 0
    child.stderr.on("data", (chunk: Buffer) => {
      stderrBytes += chunk.length
      report.set("stderrBytes", stderrBytes)
    })
    return child
  }

  query = sdk.query({
    prompt,
    options: {
      pathToClaudeCodeExecutable: args.cli,
      cwd: process.cwd(),
      env,
      tools: builtinTools,
      // Never acceptEdits or bypassPermissions, and no allowedTools: those would skip asking (M3 plan 2.1).
      permissionMode,
      settingSources: [],
      strictMcpConfig: true,
      persistSession: false,
      sessionId,
      model: args.model,
      // No skill is listed to the model (the SDK's own switch; settingSources alone does not do it).
      skills: [],
      // The flag settings layer, which loads even with settingSources: [].
      settings: flagSettings,
      ...(systemPrompt === undefined ? {} : { systemPrompt }),
      spawnClaudeCodeProcess: spawnCli,
      canUseTool: async (toolName, input, options) => {
        report.count(`can-use-tool:${toolName}`)
        // Plan mode (the reviewer) asks even about C3Code's own tools, whatever their policy
        // says (M8 run 4: submit_review was asked about, denied, and the team faulted). They run
        // without asking, as for every other role; C3Code's server checks each call.
        if (ownTools.has(toolName)) return { behavior: "allow", updatedInput: input, toolUseID: options.toolUseID }
        const id = randomUUID()
        const answered = new Promise<PermissionAnswer>((done) => permissions.set(id, done))
        if (hello.access === "worker-tools") {
          // The whole request goes to C3Code, which saves it and asks the user. The report
          // keeps only the tool's name: the input may hold anything.
          send({
            kind: "can-use-tool",
            id,
            toolName,
            input,
            toolUseID: options.toolUseID,
            cwd: process.cwd(),
            ...(options.blockedPath === undefined ? {} : { blockedPath: options.blockedPath }),
            ...(options.decisionReason === undefined ? {} : { decisionReason: options.decisionReason }),
          })
          // Waits for the user, however long that takes. Closing the bridge denies it.
          const answer = await answered
          permissions.delete(id)
          report.count(`permission:${answer.behavior}`)
          // T1 checks that a denial reached Claude with its text (the user's note, or C3Code's
          // own line). Only that there was one is recorded.
          if (answer.behavior === "deny" && answer.message !== null) report.count("permission:deny-with-message")
          return answer.behavior === "allow"
            ? { behavior: "allow", updatedInput: input, toolUseID: options.toolUseID }
            : {
                behavior: "deny",
                message: answer.message ?? "The user declined this request.",
                interrupt: answer.interrupt,
                toolUseID: options.toolUseID,
              }
        }
        send({ kind: "can-use-tool", id })
        // Deny either way. Waiting first means the denial is saved before Claude learns it.
        await Promise.race([answered, pause(30_000)])
        permissions.delete(id)
        return { behavior: "deny", message: "C3Code does not allow this tool.", toolUseID: options.toolUseID }
      },
    },
  })

  void (async () => {
    try {
      for await (const message of query) {
        const subtype = "subtype" in message && typeof message.subtype === "string" ? `/${message.subtype}` : ""
        report.count(`sdk:${message.type}${subtype}`)
        if (message.type === "result") recordResult(message as unknown as Record<string, unknown>)
        if (message.type === "system" && message.subtype === "api_retry" && apiRetries.length < 50) {
          apiRetries.push(retryRecord(message as unknown as Record<string, unknown>))
          report.set("apiRetries", apiRetries)
        }
        // The kind of API error Claude Code put on its reply, if any. No text.
        if (message.type === "assistant" && typeof message.error === "string")
          report.count(`assistant-error:${message.error}`)
        // Which tools the model called, and whether a message came from a subagent. Names only.
        if (message.type === "assistant") {
          if (message.parent_tool_use_id !== null) report.count("assistant:from-subagent")
          for (const block of message.message.content)
            if (block.type === "tool_use" || block.type === "server_tool_use") report.count(`tool-use:${block.name}`)
        }
        if (message.type === "system" && message.subtype === "init") {
          // What the model can use in a turn. Names only.
          report.set("turnInit", {
            tools: message.tools,
            mcpServers: message.mcp_servers.map((s) => ({ name: s.name, status: s.status })),
            skills: message.skills,
            plugins: (message.plugins ?? []).map((p) => p.name),
            agents: message.agents ?? [],
            slashCommands: message.slash_commands.length,
            model: message.model,
            permissionMode: message.permissionMode,
          })
        }
        send({ kind: "sdk", message })
      }
      report.set("streamEnded", true)
    } catch (error) {
      report.error("stream", error)
    }
    report.write()
  })()

  const init = await query.initializationResult()
  report.set("init", {
    commands: init.commands.map((c) => c.name),
    agents: init.agents.map((a) => a.name),
    models: init.models.length,
    outputStyle: init.output_style,
  })
  const account = await query.accountInfo()
  report.set("account", {
    apiKeySource: account.apiKeySource ?? null,
    tokenSource: account.tokenSource ?? null,
    apiProvider: account.apiProvider ?? null,
    hasSubscription: account.subscriptionType !== undefined,
    subscriptionType: account.subscriptionType ?? null,
    hasEmail: account.email !== undefined,
    hasOrganization: account.organization !== undefined,
  })
  const own = toolsForRole(hello.role as Role)
  const set = await query.setMcpServers({
    [SERVER]: {
      type: "http",
      url: hello.mcpUrl,
      headers: { Authorization: `Bearer ${hello.token}` },
      // C3Code's own tools run without asking. Every other tool is denied in canUseTool.
      tools: own.map((name) => ({ name, permission_policy: "always_allow" as const })),
    },
  })
  report.set("setMcpServers", { added: set.added, removed: set.removed, errors: Object.keys(set.errors) })

  const deadline = Date.now() + READY_LIMIT_MS
  for (;;) {
    const servers = await query.mcpServerStatus()
    const ours = servers.find((s) => s.name === SERVER)
    report.set(
      "mcpServers",
      servers.map((s) => ({
        name: s.name,
        status: s.status,
        source: s.source ?? null,
        scope: s.scope ?? null,
        tools: (s.tools ?? []).map((t) => t.name),
      })),
    )
    if (ours?.status === "connected" || ours?.status === "failed" || Date.now() > deadline) {
      const tools = (ours?.tools ?? []).map((t) => t.name.replace(`mcp__${SERVER}__`, ""))
      const others = servers.filter((s) => s.name !== SERVER).map((s) => s.name)
      // Another MCP server would give the agent tools C3Code does not control.
      const connected = ours?.status === "connected" && others.length === 0
      report.set("ready", { connected, otherServers: others })
      report.write()
      isReady = connected
      send({ kind: "ready", sessionId, tools, mcp: connected ? "connected" : "failed" })
      return
    }
    await pause(250)
  }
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
    if (value.kind === "permission" && typeof value.id === "string") {
      const allow = value.behavior === "allow"
      return permissions.get(value.id)?.({
        behavior: allow ? "allow" : "deny",
        message: typeof value.message === "string" ? value.message : null,
        interrupt: value.interrupt === true,
      })
    }
    if (value.kind === "turn") {
      const turn = parseTurn(value)
      // C3Code sends a turn only to a ready agent. Anything else is a fault in C3Code.
      if (turn === null || !isReady) {
        report.error("turn", turn === null ? "a turn that could not be read" : "a turn before ready")
        return void exit(3)
      }
      return sendTurn(turn)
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
