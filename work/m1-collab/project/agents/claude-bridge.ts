/**
 * Runs the user's installed Claude Code through the Claude Agent SDK, for one agent.
 *
 *   node claude-bridge.ts --cli <claude program> --model <id> --home-root <dir>
 *     [--auth api-key|subscription] [--home-mode own|shared --user-home <dir>] [--report <file>]
 *
 * R0 STAGE: it starts Claude Code, connects C3Code's MCP server and reports ready.
 * It never sends a prompt. A turn from C3Code stops it, because turns come in R1.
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
import { fileURLToPath } from "node:url"
import { toolsForRole } from "../src/domain.ts"
import type { Role } from "../src/contracts.ts"
import { type BridgeHello, isAuth, makeReport, MARKER, parseHello, pause, readArgs, readStdin, send } from "./common.ts"

const SERVER = "c3code"
const READY_LIMIT_MS = 40_000
const args = readArgs(
  process.argv.slice(2),
  ["cli", "model", "home-root"],
  ["report", "sdk", "auth", "home-mode", "user-home"],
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
let finishInput: () => void = () => {}
const inputDone = new Promise<void>((done) => (finishInput = done))
/** R0 sends nothing. The input stays open until C3Code closes the bridge. */
const prompt: AsyncIterable<SDKUserMessage> = {
  [Symbol.asyncIterator]: () => ({
    next: async () => {
      await inputDone
      return { done: true, value: undefined }
    },
  }),
}
/** Pending tool permission requests, answered only after C3Code saved its denial. */
const permissions = new Map<string, () => void>()

const exit = async (code: number) => {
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
  const home = mkdtempSync(join(args["home-root"], "claude-"))
  mkdirSync(join(home, "tmp"), { mode: 0o700 })
  const env: Record<string, string> = {
    PATH: "/usr/bin:/bin",
    TMPDIR: join(home, "tmp"),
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
    // strictMcpConfig already skips claude.ai connectors and plugin servers; this is a second guard.
    ENABLE_CLAUDEAI_MCP_SERVERS: "false",
    CLAUDE_AGENT_SDK_CLIENT_APP: "c3code-m1/0.0.0",
  }
  const sessionId = randomUUID()
  report.set("sdkVersion", sdkVersion())
  report.set("settings", {
    auth,
    homeMode: shared ? "shared" : "own",
    tools: [],
    settingSources: [],
    strictMcpConfig: true,
    persistSession: false,
    model: args.model,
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
      tools: [],
      settingSources: [],
      strictMcpConfig: true,
      persistSession: false,
      sessionId,
      model: args.model,
      maxBudgetUsd: 0.5,
      spawnClaudeCodeProcess: spawnCli,
      canUseTool: async (toolName, _input, options) => {
        report.count(`can-use-tool:${toolName}`)
        const id = randomUUID()
        const answered = new Promise<void>((done) => permissions.set(id, done))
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
    if (value.kind === "permission" && typeof value.id === "string") return permissions.get(value.id)?.()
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
