/**
 * The bridge between C3Code and one ACP agent (M4: dsh, Antigravity), using the official
 * TypeScript SDK `@agentclientprotocol/sdk` (decision 5). Promises stay inside this bridge.
 *
 *   node agents/acp-bridge.ts --agent '<JSON array: program and arguments>'
 *     [--secret-env NAME] [--report <file>] [--make-dirs NAME,NAME] [--require-stderr <text>]
 *
 * It starts the agent in its own working directory (the worktree), in this process's
 * group, and speaks ACP v1 over the agent's stdin and stdout. Towards C3Code it sends the
 * lines src/runtime/chat/acpAdapter.ts reads. The rules (v0.1-plan 5.2, M4-TEST-PLAN.md section 2):
 *
 * - It works only from what `initialize` declares, never from the agent's name. C3Code's
 *   MCP server goes in `session/new` as HTTP when `mcpCapabilities.http` is declared, and
 *   otherwise through agents/mcp-stdio-forward.ts.
 * - It advertises no client file system and no terminal. Any request it does not support,
 *   extension requests included, is answered at once with JSON-RPC "method not found";
 *   other notifications are recorded.
 * - Every `session/request_permission` goes to C3Code and waits for the user. It answers
 *   only with one-time options (`allow_once`, `reject_once`), never `allow_always`.
 * - A subagent update or a web fetch is forbidden. Output while no prompt is in flight is
 *   the agent continuing on its own, which stops the team.
 * - When C3Code closes stdin: cancel the prompt in flight and wait (up to 3 s) for it to
 *   return, close the session, end the agent, exit.
 *
 * The C3Code credential arrives only on stdin. The agent's own key (hello.secret), if any,
 * goes to the agent in the environment variable named by --secret-env, and nowhere else.
 */
import { type ChildProcess, spawn } from "node:child_process"
import { mkdirSync, realpathSync } from "node:fs"
import { isAbsolute, join, resolve } from "node:path"
import { Readable, Writable } from "node:stream"
import { client, ndJsonStream, RequestError } from "@agentclientprotocol/sdk"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import type {
  InitializeResponse,
  McpServer,
  RequestPermissionRequest,
  RequestPermissionResponse,
  SessionNotification,
} from "@agentclientprotocol/sdk"
import {
  type BridgeHello,
  isObject,
  MARKER,
  makeReport,
  parseHello,
  parseTurn,
  pause,
  readArgs,
  readStdin,
  send,
} from "./common.ts"

const args = readArgs(process.argv.slice(2), ["agent"], ["secret-env", "report", "make-dirs", "require-stderr"])
const report = makeReport(args.report)
const agentCommand = JSON.parse(args.agent) as unknown
if (!Array.isArray(agentCommand) || agentCommand.length === 0 || !agentCommand.every((a) => typeof a === "string")) {
  throw new Error("--agent must be a JSON array of strings")
}
// `{launch}` in an argument becomes this launch's id, for a per-launch path such as a log file.
const [program, ...programArgs] = (agentCommand as Array<string>).map((a) =>
  a.replaceAll("{launch}", process.env[MARKER] || "no-launch"),
)
const FORWARDER = join(import.meta.dirname, "mcp-stdio-forward.ts")
/** How long the bridge waits, after the session is ready, for the line --require-stderr names. */
const REQUIRED_STDERR_WAIT_MS = 10_000
/** Session updates that may arrive with no prompt in flight. */
const IDLE_UPDATES: ReadonlySet<string> = new Set([
  "available_commands_update",
  "config_option_update",
  "session_info_update",
  "usage_update",
  "current_mode_update",
])

let hello: BridgeHello | null = null
let child: ChildProcess | null = null
let sessionId: string | null = null
let initialized: InitializeResponse | null = null
let promptInFlight: string | null = null
/** Settles when the prompt in flight returns, however it ends. */
let promptSettled: Promise<unknown> | null = null
let firstTurn = true
let ending = false
/** Permission requests waiting for C3Code, by id. */
const waiting = new Map<string, (behavior: "allow" | "deny" | "cancel") => void>()
/** Tool calls the user approved, by tool call id, with the request id C3Code knows. */
const approvedCalls = new Map<string, string>()
/** Tool calls that were asked about (approved or not). */
const askedCalls = new Set<string>()
/** Tool calls already reported as finished. */
const finished = new Set<string>()
const toolKinds = new Map<string, string>()
const unsupported: Array<string> = []
/** Every tool call the agent reported, as first seen (R1 reads them for forbidden tools). */
const toolCalls: Array<{ id: string; kind: string; title: string | null; input: string | null }> = []
/**
 * What each tool call is, from whichever update carried it: dsh sends the title and input
 * only in the first update, and its permission requests may carry neither (M4 R1).
 */
const toolTitles = new Map<string, string>()
const toolRaw = new Map<string, unknown>()
/** The input of each permission request, by field names only, to learn an agent's shape. */
const askShapes: Array<{ title: string | null; inputKeys: Array<string> | null; locations: number }> = []
/** One record per prompt: how it ended, and the usage the agent last reported. */
const turns: Array<unknown> = []
const otherNotifications: Array<unknown> = []
/** Updates that arrived with no prompt in flight, as sent (R0 reads them for tool and command lists). */
const idleUpdates: Array<unknown> = []

const optionFor = (request: RequestPermissionRequest, allow: boolean) => {
  const kinds = allow ? ["allow_once"] : ["reject_once", "reject_always"]
  for (const kind of kinds) {
    const option = request.options.find((o) => o.kind === kind)
    if (option !== undefined) return option.optionId
  }
  return null
}

/** The command in a tool call's input: `command` (ACP's examples, dsh) or `CommandLine` (Antigravity 1.5). */
const commandOf = (raw: unknown): string | null => {
  if (!isObject(raw)) return null
  const command = raw.command ?? raw.CommandLine
  if (typeof command === "string") return command
  if (Array.isArray(command) && command.every((c) => typeof c === "string")) return command.join(" ")
  return null
}

/**
 * dsh 0.2.2 reports every tool as kind "other" (M4 R1); its tool names say what they do.
 * Only a kind of "other" (or none) is refined, so an agent's own kind always stands.
 */
const KIND_BY_NAME: Readonly<Record<string, string>> = {
  bash: "execute",
  pwsh: "execute",
  write: "edit",
  edit: "edit",
  apply_patch: "edit",
  str_replace_editor: "edit",
  read: "read",
  read_image: "read",
  glob: "search",
  grep: "search",
}
const kindOf = (kind: string | null | undefined, title: string | null | undefined): string =>
  kind !== undefined && kind !== null && kind !== "other" ? kind : (KIND_BY_NAME[title ?? ""] ?? kind ?? "other")

/** The files a tool call changes: its locations, or (dsh) the `file_path` in its input. */
const filesOf = (locations: ReadonlyArray<{ readonly path: string }> | null | undefined, raw: unknown) => {
  const listed = (locations ?? []).map((l) => l.path)
  if (listed.length > 0 || !isObject(raw)) return listed
  const path = raw.file_path ?? raw.path
  return typeof path === "string" && path !== "" ? [isAbsolute(path) ? path : resolve(sessionCwd, path)] : []
}

/** A short, readable form of a tool call's input: its command, or the start of its JSON. */
const inputOf = (raw: unknown): string | null => {
  if (raw === undefined || raw === null) return null
  const command = commandOf(raw)
  if (command !== null) return command.slice(0, 300)
  try {
    return JSON.stringify(raw).slice(0, 300)
  } catch {
    return null
  }
}

const remember = (id: string, title: string | null | undefined, raw: unknown) => {
  if (typeof title === "string" && title !== "" && !toolTitles.has(id)) toolTitles.set(id, title)
  if (raw !== undefined && raw !== null && !toolRaw.has(id)) toolRaw.set(id, raw)
  const entry = toolCalls.find((c) => c.id === id)
  if (entry !== undefined) {
    entry.title ??= toolTitles.get(id) ?? null
    entry.input ??= inputOf(toolRaw.get(id))
  }
}

const onPermission = async (request: RequestPermissionRequest): Promise<RequestPermissionResponse> => {
  report.count("request:session/request_permission")
  // Once C3Code has closed, nothing is asked: the turn is being cancelled.
  if (ending) {
    report.count("permission:after-end")
    return { outcome: { outcome: "cancelled" } }
  }
  flushSaid()
  const { toolCall } = request
  remember(toolCall.toolCallId, toolCall.title, toolCall.rawInput)
  if (askShapes.length < 20) {
    askShapes.push({
      title: toolCall.title ?? null,
      inputKeys: isObject(toolCall.rawInput) ? Object.keys(toolCall.rawInput) : null,
      locations: toolCall.locations?.length ?? 0,
    })
    report.set("askShapes", askShapes)
  }
  const raw = toolCall.rawInput ?? toolRaw.get(toolCall.toolCallId)
  const id = `${toolCall.toolCallId}#${askedCalls.size + 1}`
  askedCalls.add(toolCall.toolCallId)
  const toolKind = kindOf(toolCall.kind ?? toolKinds.get(toolCall.toolCallId), toolTitles.get(toolCall.toolCallId))
  const behavior = await new Promise<"allow" | "deny" | "cancel">((answer) => {
    waiting.set(id, answer)
    send({
      kind: "ask",
      id,
      toolKind,
      title: toolCall.title ?? toolTitles.get(toolCall.toolCallId) ?? null,
      command: commandOf(raw),
      files: filesOf(toolCall.locations, raw),
      cwd: sessionCwd,
    })
  })
  waiting.delete(id)
  report.count(`permission:${behavior}`)
  if (behavior === "cancel") return { outcome: { outcome: "cancelled" } }
  const optionId = optionFor(request, behavior === "allow")
  if (optionId === null) {
    // No one-time option to choose: refuse rather than pick a lasting one.
    report.count("permission:no-one-time-option")
    return { outcome: { outcome: "cancelled" } }
  }
  if (behavior === "allow") approvedCalls.set(toolCall.toolCallId, id)
  return { outcome: { outcome: "selected", optionId } }
}

/** ACP sends the agent's words in pieces, with no end: they end when it does something else. */
let saying = ""
/** More than C3Code keeps of one piece (contracts' SAID_MAX), so it sees that there was more. */
const SAID_LIMIT = 40_000
const flushSaid = () => {
  if (saying.trim() !== "") send({ kind: "said", text: saying })
  saying = ""
}

const onUpdate = (notification: SessionNotification) => {
  const { update } = notification
  const kind = update.sessionUpdate
  report.count(`update:${kind}`)
  if (notification.sessionId !== sessionId) return send({ kind: "forbidden", detail: "update for another session" })
  if (kind === "subagent_update") return send({ kind: "forbidden", detail: "subagent update" })
  if (promptInFlight === null && !IDLE_UPDATES.has(kind) && !ending) {
    return send({ kind: "self-continue", detail: kind })
  }
  if (kind === "agent_message_chunk") {
    if (update.content.type === "text" && saying.length < SAID_LIMIT) saying += update.content.text
    return
  }
  if (kind !== "usage_update") flushSaid()
  if (promptInFlight === null && idleUpdates.length < 20) {
    idleUpdates.push(update)
    report.set("idleUpdates", idleUpdates)
  }
  if (kind === "available_commands_update")
    report.set(
      "availableCommands",
      update.availableCommands.map((c) => ({ name: c.name, description: c.description ?? null })),
    )
  if (kind === "usage_update") {
    usage = { used: update.used, size: update.size, cost: update.cost ?? null }
    report.set("usage", usage)
    // Written at once: the runner reads the cost while the turn runs (M4 plan: stop above $0.50).
    report.write()
  }
  if (kind !== "tool_call" && kind !== "tool_call_update") return
  const toolKind = kindOf(
    update.kind ?? toolKinds.get(update.toolCallId),
    update.title ?? toolTitles.get(update.toolCallId),
  )
  if (!toolKinds.has(update.toolCallId) && toolCalls.length < 50) {
    toolCalls.push({ id: update.toolCallId, kind: toolKind, title: null, input: null })
  }
  remember(update.toolCallId, update.title, update.rawInput)
  report.set("toolCalls", toolCalls)
  toolKinds.set(update.toolCallId, toolKind)
  report.count(`tool:${toolKind}`)
  if (toolKind === "fetch") return send({ kind: "forbidden", detail: `web fetch: ${update.title ?? ""}` })
  const status = update.status ?? null
  if ((status !== "completed" && status !== "failed") || finished.has(update.toolCallId)) return
  finished.add(update.toolCallId)
  const approved = approvedCalls.get(update.toolCallId)
  if (approved !== undefined) return send({ kind: "done", id: approved })
  // Ran without a request. Reads are expected; writes are recorded, and found again
  // afterwards by comparing the worktree. A declined call does not run.
  if (!askedCalls.has(update.toolCallId))
    send({
      kind: "unasked",
      toolKind,
      title: toolTitles.get(update.toolCallId) ?? null,
      input: inputOf(toolRaw.get(update.toolCallId)),
    })
}

const sessionCwd = realpathSync(process.cwd())

const mcpServer = (h: BridgeHello): McpServer => {
  if (initialized?.agentCapabilities?.mcpCapabilities?.http === true) {
    return {
      type: "http",
      name: "c3code",
      url: h.mcpUrl,
      headers: [{ name: "Authorization", value: `Bearer ${h.token}` }],
    }
  }
  // stdio only: a forwarder of this launch, with this launch's credential.
  report.set("mcpForwarder", true)
  return {
    name: "c3code",
    command: process.execPath,
    args: [FORWARDER, "--url", h.mcpUrl],
    env: [{ name: "C3_MCP_TOKEN", value: h.token }],
  }
}

const app = client({ name: "c3code-acp-bridge" })
  .onRequest("session/request_permission", ({ params }) => onPermission(params))
  .onNotification("session/update", ({ params }) => {
    onUpdate(params)
  })
  .onRequest("*", ({ method }) => {
    unsupported.push(`request ${method}`)
    report.set("unsupported", unsupported.slice(0, 50))
    throw RequestError.methodNotFound(method)
  })
  .onNotification("*", ({ method, params }) => {
    if (otherNotifications.length < 20) otherNotifications.push({ method, params })
    report.set("otherNotifications", otherNotifications)
  })

let connection: ReturnType<typeof app.connect> | null = null

const start = async (h: BridgeHello) => {
  report.hide(h.token)
  report.hide(h.secret)
  const env = { ...process.env }
  if (args["secret-env"] !== undefined && h.secret !== null) env[args["secret-env"]] = h.secret
  // The launch's own folders (C3Code sets them per launch, such as dsh's DSH_HOME and TMPDIR).
  for (const name of (args["make-dirs"] ?? "").split(",").filter((n) => n !== "")) {
    const dir = env[name]
    if (dir !== undefined && dir !== "") mkdirSync(dir, { recursive: true, mode: 0o700 })
  }
  report.set("agent", { program: realpathOrSame(program!), args: programArgs, cwd: sessionCwd })
  child = spawn(program!, programArgs, { cwd: sessionCwd, env, stdio: ["pipe", "pipe", "pipe"] })
  let stderr = ""
  // A line the agent must print before C3Code uses it, such as the dsh plugin's "loaded"
  // line (--require-stderr): without it the agent's safeguard is not in place.
  const required = args["require-stderr"] ?? null
  let seenRequired = required === null
  const requiredSeen = new Promise<void>((done) => {
    if (seenRequired) done()
    child!.stderr?.on("data", (d: Buffer) => {
      stderr = (stderr + d.toString()).slice(-4000)
      report.set("stderrTail", report.scrub(stderr))
      if (!seenRequired && required !== null && stderr.includes(required)) {
        seenRequired = true
        done()
      }
    })
  })
  child.on("exit", (code, signal) => {
    report.set("agentExit", { code, signal })
    report.write()
    if (!ending) process.exit(1)
  })
  const stream = ndJsonStream(
    Writable.toWeb(child.stdin!) as WritableStream<Uint8Array>,
    Readable.toWeb(child.stdout!) as ReadableStream<Uint8Array>,
  )
  connection = app.connect(stream)
  const { agent } = connection
  initialized = await agent.request("initialize", {
    protocolVersion: 1,
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    clientInfo: { name: "c3code", version: "0.0.0" },
  })
  report.set("initialize", initialized)
  try {
    const session = await agent.request("session/new", { cwd: sessionCwd, mcpServers: [mcpServer(h)] })
    sessionId = session.sessionId
    report.set("session", { sessionId, configOptions: (session as { configOptions?: unknown }).configOptions ?? null })
    report.set("sessionNew", session)
    const tools = await listC3CodeTools(h)
    report.set("c3codeTools", tools)
    await Promise.race([requiredSeen, pause(REQUIRED_STDERR_WAIT_MS)])
    report.set("requiredStderrSeen", seenRequired)
    if (!seenRequired) {
      report.write()
      return send({ kind: "safeguard-missing", detail: "the agent did not print the line its safeguard prints" })
    }
    send({ kind: "ready", sessionId, tools, mcp: "connected" })
  } catch (error) {
    report.error("session/new", error)
    send({ kind: "ready", sessionId: "none", tools: [], mcp: "failed" })
  }
  report.write()
}

/**
 * C3Code's tools for this launch's role, as its MCP server lists them. ACP has no way for
 * an agent to report the tools it sees, so the bridge asks the server itself, with the
 * launch's own credential. This is why, for ACP agents, the server's "this launch
 * connected" check is met by the bridge and not proven for the agent (M4 report).
 */
const listC3CodeTools = async (h: BridgeHello) => {
  const mcp = new Client({ name: "c3code-acp-bridge", version: "0.0.0" })
  await mcp.connect(
    new StreamableHTTPClientTransport(new URL(h.mcpUrl), {
      requestInit: { headers: { Authorization: `Bearer ${h.token}` } },
    }),
  )
  try {
    return (await mcp.listTools()).tools.map((t) => t.name)
  } finally {
    await mcp.close()
  }
}

const realpathOrSame = (path: string) => {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

let usage: unknown = null
const lastUsage = () => usage

const prompt = async (turnId: string, text: string) => {
  if (connection === null || sessionId === null || hello === null) return report.error("turn", "a turn before ready")
  if (promptInFlight !== null) return report.error("turn", "a turn while another is running")
  // The instructions go first in the first prompt: ACP has no standard field for them.
  const full = firstTurn && hello.instructions !== null ? `${hello.instructions}\n\n${text}` : text
  firstTurn = false
  promptInFlight = turnId
  send({ kind: "started", turnId })
  try {
    const pending = connection.agent.request("session/prompt", {
      sessionId,
      prompt: [{ type: "text", text: full }],
    })
    promptSettled = pending.catch(() => null)
    const response = await pending
    promptInFlight = null
    // ACP's field for extra data, where an agent may put its token counts.
    // oxlint-disable-next-line eslint/no-underscore-dangle
    turns.push({ turnId, stopReason: response.stopReason, meta: response._meta ?? null, usage: lastUsage() })
    report.set("turns", turns)
    flushSaid()
    send({ kind: "ended", turnId, stopReason: response.stopReason })
  } catch (error) {
    promptInFlight = null
    turns.push({ turnId, stopReason: "error", meta: null, usage: lastUsage() })
    report.set("turns", turns)
    report.error("prompt", error)
    flushSaid()
    send({ kind: "ended", turnId, stopReason: "refusal" })
  }
  report.write()
}

const end = async () => {
  if (ending) return
  ending = true
  try {
    if (connection !== null && sessionId !== null) {
      const inFlight = promptInFlight !== null
      if (inFlight) {
        report.count("sent:session/cancel")
        await connection.agent.notify("session/cancel", { sessionId })
      }
      // ACP: after session/cancel, the client answers waiting requests as cancelled, then
      // waits for the prompt to return (as cancelled) before closing the session.
      for (const answer of waiting.values()) answer("cancel")
      if (inFlight && promptSettled !== null)
        report.set(
          "cancelWait",
          await Promise.race([
            promptSettled.then(() => "ended" as const),
            new Promise<"timeout">((done) => setTimeout(() => done("timeout"), 3_000)),
          ]),
        )
      if (initialized?.agentCapabilities?.sessionCapabilities?.close == null) report.set("sessionClose", "not-declared")
      else {
        report.set("sessionClose", "sent")
        const closed = await Promise.race([
          connection.agent.request("session/close", { sessionId }).then(() => "closed" as const),
          new Promise<"timeout">((done) => setTimeout(() => done("timeout"), 5_000)),
        ])
        report.set("sessionClose", closed)
      }
    } else {
      for (const answer of waiting.values()) answer("cancel")
      report.set("sessionClose", "no-session")
    }
  } catch (error) {
    report.error("close", error)
  }
  connection?.close()
  child?.stdin?.end()
  const exited = child === null || child.exitCode !== null || child.signalCode !== null
  if (!exited) {
    child!.kill("SIGTERM")
    const timer = setTimeout(() => child!.kill("SIGKILL"), 3_000)
    await new Promise((done) => child!.once("exit", done))
    clearTimeout(timer)
  }
  report.write()
  process.exit(0)
}

// Signalled before the session was closed (C3Code stopped waiting): record it, then go.
process.on("SIGTERM", () => {
  report.set("signalled", { signal: "SIGTERM", ending })
  report.write()
  process.exit(1)
})

readStdin(
  (value) => {
    if (hello === null) {
      hello = parseHello(value)
      if (hello === null) return report.error("hello", "not a hello")
      void start(hello).catch((error) => {
        report.error("start", error)
        send({ kind: "ready", sessionId: "none", tools: [], mcp: "failed" })
        report.write()
      })
      return
    }
    if (value.kind === "permission") {
      const { id, behavior } = value
      if (typeof id !== "string" || (behavior !== "allow" && behavior !== "deny" && behavior !== "cancel")) return
      waiting.get(id)?.(behavior)
      return
    }
    const turn = parseTurn(value)
    if (turn !== null) void prompt(turn.turnId, turn.text)
    else report.count("unknown-from-c3code")
  },
  () => void end(),
)
