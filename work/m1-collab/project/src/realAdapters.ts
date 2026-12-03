/**
 * Adapters for the real CLIs. C3Code does not talk to them directly: each runs
 * under a small bridge program (`agents/`), which C3Code starts and which passes
 * the CLI's own messages on, one JSON message per line:
 *
 *   bridge -> C3Code   {kind:"ready"}       MCP is connected and its tools were listed
 *                      {kind:"sdk"}         one Claude Agent SDK message, unchanged
 *                      {kind:"can-use-tool"} Claude asks whether it may use a tool
 *                      {kind:"rpc"}         one Codex app-server message, unchanged
 *   C3Code -> bridge   {kind:"hello"}       MCP address, C3Code credential, API key, instructions
 *                      {kind:"turn"}        one turn's text, with C3Code's turn id
 *                      {kind:"permission"}  the answer to can-use-tool: always deny
 *                      {kind:"reply"}       the answer to a Codex request: always deny
 *
 * A turn is matched to the CLI's own messages:
 *   Claude  the bridge sends the turn as a user message whose uuid is C3Code's turn id.
 *           Claude Code stamps it on the turn's first assistant message and on its
 *           one result (`user_message_uuid`).
 *   Codex   the bridge sends `turn/start` with C3Code's turn id as the request id. The
 *           reply gives Codex's own turn id, which every event of that turn carries.
 *
 * Anything not listed here as harmless stops the team. So does anything that only
 * belongs in a turn when no turn is running, and any sign that the agent ran a
 * command, changed a file, searched the web or started another agent.
 */
import {
  type Adapter,
  type AgentSignal,
  fault,
  isObject,
  type Json,
  line,
  parse,
  ready,
  unknown,
} from "./adapterKit.ts"
import type { Role, TurnOutcome } from "./contracts.ts"
import { instructionsFor, turnText } from "./prompts.ts"

const unexpectedTurn = fault("unexpected-turn")
const forbidden = fault("forbidden-action")

const turn = (turnId: string, input: unknown) => line({ kind: "turn", turnId, text: turnText(input) })
const hello: Adapter["hello"] = (h) => line({ kind: "hello", ...h, instructions: instructionsFor(h.role as Role) })

// ---------------------------------------------------------------- Claude

const MCP_PREFIX = "mcp__c3code__"
/** `system` messages that may come during a turn and change nothing C3Code tracks. */
const CLAUDE_SYSTEM_HARMLESS: ReadonlySet<string> = new Set([
  "init",
  "status",
  "api_retry",
  "compact_boundary",
  "session_state_changed",
  "thinking_tokens",
  "informational",
  "notification",
  "permission_denied",
  "model_refusal_fallback",
  "model_refusal_no_fallback",
])
/** `system` messages that show hooks, background tasks, plugins or saved memories at work. */
const CLAUDE_SYSTEM_FORBIDDEN: ReadonlySet<string> = new Set([
  "hook_started",
  "hook_progress",
  "hook_response",
  "task_started",
  "task_updated",
  "task_progress",
  "task_notification",
  "plugin_install",
  "local_command_output",
  "memory_recall",
])
/** Top-level messages that may come during a turn and change nothing C3Code tracks. */
const CLAUDE_TURN_HARMLESS: ReadonlySet<string> = new Set(["stream_event", "tool_progress", "tool_use_summary"])
const CLAUDE_ERRORS: ReadonlySet<string> = new Set([
  "error_during_execution",
  "error_max_turns",
  "error_max_budget_usd",
  "error_max_structured_output_retries",
])

/**
 * States of a `command_lifecycle` message (Claude Code 2.1.333, not in the SDK's types).
 * Claude Code sends them for each message C3Code stamps with a uuid, so C3Code's turn id.
 */
const LIFECYCLE_RUNNING: ReadonlySet<string> = new Set(["queued", "started", "completed"])
/** The message did not run, or its turn was stopped. */
const LIFECYCLE_ENDED: Readonly<Record<string, TurnOutcome>> = {
  cancelled: "interrupted",
  discarded: "interrupted",
  refused: "failed",
}

/** True if an assistant message uses anything but C3Code's tools. */
const usesOtherTools = (message: Json) => {
  const content = isObject(message.message) ? message.message.content : undefined
  if (!Array.isArray(content)) return false
  return content.some(
    (block) =>
      isObject(block) &&
      (block.type === "server_tool_use" ||
        (block.type === "tool_use" && !(typeof block.name === "string" && block.name.startsWith(MCP_PREFIX)))),
  )
}

export const claude = (): Adapter => {
  let current: string | null = null
  let startedFor: string | null = null
  const past = new Set<string>()

  const started = (): ReadonlyArray<AgentSignal> => {
    if (current === null || startedFor === current) return []
    startedFor = current
    return [{ type: "started", turnId: current, providerTurnId: current }]
  }

  /** The stamp names this turn, an earlier one, or none. Anything else is not ours. */
  const stamp = (message: Json): "current" | "past" | "none" | "other" => {
    const id = message.user_message_uuid
    if (id === undefined || id === null) return "none"
    if (typeof id !== "string") return "other"
    if (id === current) return "current"
    return past.has(id) ? "past" : "other"
  }

  const sdkMessage = (message: Json): ReadonlyArray<AgentSignal> => {
    const { type } = message
    if (type === "rate_limit_event") return []
    if (type === "system") {
      const subtype = typeof message.subtype === "string" ? message.subtype : ""
      if (CLAUDE_SYSTEM_FORBIDDEN.has(subtype)) return forbidden
      if (!CLAUDE_SYSTEM_HARMLESS.has(subtype)) return unknown
      return current === null ? unexpectedTurn : []
    }
    if (type === "assistant") {
      // Another agent's message (a subagent), or a tool C3Code does not provide.
      if (message.parent_tool_use_id !== null && message.parent_tool_use_id !== undefined) return forbidden
      if (usesOtherTools(message)) return forbidden
      const s = stamp(message)
      if (s === "past") return []
      if (s === "other" || current === null) return unexpectedTurn
      return started()
    }
    if (type === "command_lifecycle") {
      const id = message.command_uuid
      const state = typeof message.state === "string" ? message.state : ""
      if (typeof id !== "string" || !(LIFECYCLE_RUNNING.has(state) || state in LIFECYCLE_ENDED)) return unknown
      // A scheduled wakeup that Claude Code started on its own.
      if (message.wakeup_source !== undefined) return forbidden
      // 'completed' follows the turn's result, so it names a turn that has ended.
      if (past.has(id)) return []
      // A command C3Code did not send, such as one Claude Code queued itself.
      if (id !== current) return unexpectedTurn
      if (state === "started") return started()
      if (LIFECYCLE_RUNNING.has(state)) return []
      const turnId = current
      past.add(turnId)
      current = null
      return [
        {
          type: "ended",
          turnId,
          providerTurnId: startedFor === turnId ? turnId : null,
          outcome: LIFECYCLE_ENDED[state]!,
        },
      ]
    }
    if (type === "user") return current === null ? unexpectedTurn : []
    if (typeof type === "string" && CLAUDE_TURN_HARMLESS.has(type)) return current === null ? unexpectedTurn : []
    if (type === "result") {
      const s = stamp(message)
      if (s === "past") return []
      if (s === "other" || current === null) return unexpectedTurn
      const { subtype } = message
      let outcome: TurnOutcome
      if (subtype === "success") outcome = message.is_error === true ? "failed" : "completed"
      else if (typeof subtype === "string" && CLAUDE_ERRORS.has(subtype)) outcome = "failed"
      else return unknown
      const turnId = current
      past.add(turnId)
      current = null
      return [{ type: "ended", turnId, providerTurnId: turnId, outcome }]
    }
    return unknown
  }

  return {
    hello,
    turn: (turnId, input) => {
      current = turnId
      return turn(turnId, input)
    },
    decode: (text) => {
      const value = parse(text)
      switch (value?.kind) {
        case "ready":
          return ready(value)
        case "can-use-tool":
          return typeof value.id === "string"
            ? [{ type: "approval", reply: line({ kind: "permission", id: value.id, behavior: "deny" }) }]
            : unknown
        case "sdk":
          return isObject(value.message) ? sdkMessage(value.message) : unknown
        default:
          return unknown
      }
    },
  }
}

// ---------------------------------------------------------------- Codex

const DENIED = "C3Code does not allow this."

/** How to refuse each request Codex 0.173.0 can send (`ServerRequest.json`, same as 0.172.0). */
export const CODEX_DENIALS: Readonly<Record<string, Json>> = {
  "item/commandExecution/requestApproval": { decision: "decline" },
  "item/fileChange/requestApproval": { decision: "decline" },
  // There is no "deny": grant nothing, for this turn only.
  "item/permissions/requestApproval": { permissions: {}, scope: "turn" },
  "mcpServer/elicitation/request": { action: "decline" },
  applyPatchApproval: { decision: { denied: { rejection: DENIED } } },
  execCommandApproval: { decision: { denied: { rejection: DENIED } } },
}

/** Requests that have no safe answer. C3Code refuses them and stops the team. */
export const CODEX_UNSUPPORTED: Readonly<Record<string, Json | null>> = {
  "item/tool/requestUserInput": null,
  "item/tool/call": { success: false, contentItems: [] },
  "account/chatgptAuthTokens/refresh": null,
  "attestation/generate": null,
}

/** Notifications that change nothing C3Code tracks, at any time. */
export const CODEX_HARMLESS: ReadonlySet<string> = new Set([
  "thread/started",
  "thread/status/changed",
  "mcpServer/startupStatus/updated",
  "account/updated",
  "account/rateLimits/updated",
  "configWarning",
  "warning",
  "deprecationNotice",
  "skills/changed",
  "app/list/updated",
])

/** Notifications that belong to a running turn and change nothing C3Code tracks. */
export const CODEX_TURN_HARMLESS: ReadonlySet<string> = new Set([
  "item/agentMessage/delta",
  "item/reasoning/summaryTextDelta",
  "item/reasoning/summaryPartAdded",
  "item/reasoning/textDelta",
  "item/plan/delta",
  "item/mcpToolCall/progress",
  "turn/plan/updated",
  "turn/diff/updated",
  "turn/moderationMetadata",
  "thread/tokenUsage/updated",
  "model/rerouted",
  "model/safetyBuffering/updated",
  "serverRequest/resolved",
  // A model error. `willRetry: false` is followed by a failed `turn/completed`.
  "error",
])

/** Items a C3Code agent may produce. Every other kind is something it must not do. */
export const CODEX_ITEMS: ReadonlySet<string> = new Set([
  "userMessage",
  "agentMessage",
  "reasoning",
  "plan",
  "mcpToolCall",
  "contextCompaction",
])

const CODEX_OUTCOMES: Readonly<Record<string, TurnOutcome>> = {
  completed: "completed",
  failed: "failed",
  interrupted: "interrupted",
}

const isRequestId = (id: unknown) => typeof id === "string" || (typeof id === "number" && Number.isInteger(id))

const reply = (body: Json): AgentSignal => ({ type: "approval", reply: line({ kind: "reply", message: body }) })

const isTurnMethod = (method: string) =>
  method.startsWith("turn/") ||
  method.startsWith("item/") ||
  method.startsWith("hook/") ||
  CODEX_TURN_HARMLESS.has(method)

/** Codex's turn id in a notification's params, from `turnId` or `turn.id`. */
const turnIdOf = (params: Json): string | null => {
  if (typeof params.turnId === "string") return params.turnId
  return isObject(params.turn) && typeof params.turn.id === "string" ? params.turn.id : null
}

/** Answers a request from Codex: a denial, or a refusal that also stops the team. */
const request = (id: unknown, method: string): ReadonlyArray<AgentSignal> => {
  if (!isRequestId(id)) return unknown
  if (Object.hasOwn(CODEX_DENIALS, method)) return [reply({ id, result: CODEX_DENIALS[method] })]
  if (Object.hasOwn(CODEX_UNSUPPORTED, method)) {
    const result = CODEX_UNSUPPORTED[method]
    const body = result == null ? { id, error: { code: -32000, message: DENIED } } : { id, result }
    return [reply(body), ...fault("unsupported-request")]
  }
  return [reply({ id, error: { code: -32601, message: DENIED } }), ...unknown]
}

/** Checks one item of a turn. */
const item = (params: Json): ReadonlyArray<AgentSignal> => {
  const it = params.item
  if (!isObject(it) || typeof it.type !== "string") return unknown
  if (!CODEX_ITEMS.has(it.type)) return forbidden
  // An MCP tool from any server but C3Code's.
  if (it.type === "mcpToolCall" && it.server !== "c3code") return forbidden
  return []
}

/** One turn has a start, its items and an end. More than this before the reply is not one turn. */
const EARLY_LIMIT = 500

export const codex = (): Adapter => {
  let current: { readonly turnId: string; providerTurnId: string | null } | null = null
  /** Turn notifications that came before the `turn/start` reply that names the turn. */
  let early: Array<Json> = []
  const past = new Set<string>()
  const pastRequests = new Set<string>()

  /** The reply to `turn/start`, whose request id is C3Code's turn id. */
  const turnReply = (message: Json): ReadonlyArray<AgentSignal> => {
    if (typeof message.id === "string" && pastRequests.has(message.id)) return []
    if (current === null || message.id !== current.turnId) return unknown
    const { turnId } = current
    if ("error" in message) {
      // Codex refused to start the turn, so there must be no events for one.
      if (current.providerTurnId !== null || early.length > 0) return unexpectedTurn
      pastRequests.add(turnId)
      current = null
      return [{ type: "ended", turnId, providerTurnId: null, outcome: "failed" }]
    }
    const started = isObject(message.result) ? message.result.turn : undefined
    if (!isObject(started) || typeof started.id !== "string") return unknown
    if (current.providerTurnId !== null) return current.providerTurnId === started.id ? [] : unexpectedTurn
    if (past.has(started.id)) return unexpectedTurn
    current.providerTurnId = started.id
    const waiting = early
    early = []
    return [{ type: "started", turnId, providerTurnId: started.id }, ...waiting.flatMap(turnNotification)]
  }

  const turnNotification = (message: Json): ReadonlyArray<AgentSignal> => {
    const method = String(message.method)
    const params = isObject(message.params) ? message.params : {}
    // Hooks, commands and file changes have their own notifications; none may appear.
    if (
      method.startsWith("hook/") ||
      method.startsWith("item/commandExecution/") ||
      method.startsWith("item/fileChange/")
    )
      return forbidden
    const providerTurnId = turnIdOf(params)
    if (providerTurnId !== null && past.has(providerTurnId)) return []
    if (current === null) return unexpectedTurn
    if (current.providerTurnId === null) {
      if (providerTurnId === null && method !== "serverRequest/resolved") return unexpectedTurn
      early.push(message)
      return early.length <= EARLY_LIMIT ? [] : unexpectedTurn
    }
    // Every turn notification but serverRequest/resolved names its turn.
    if (providerTurnId === null ? method !== "serverRequest/resolved" : providerTurnId !== current.providerTurnId)
      return unexpectedTurn
    const { turnId } = current
    switch (method) {
      case "turn/started":
        return isObject(params.turn) && params.turn.status === "inProgress" ? [] : unknown
      case "turn/completed": {
        const status = isObject(params.turn) ? params.turn.status : undefined
        const outcome =
          typeof status === "string" && Object.hasOwn(CODEX_OUTCOMES, status) ? CODEX_OUTCOMES[status] : undefined
        if (outcome === undefined) return unknown
        past.add(current.providerTurnId)
        pastRequests.add(turnId)
        const ended: AgentSignal = { type: "ended", turnId, providerTurnId: current.providerTurnId, outcome }
        current = null
        return [ended]
      }
      case "item/started":
      case "item/completed":
        return item(params)
      default:
        return CODEX_TURN_HARMLESS.has(method) ? [] : unknown
    }
  }

  const codexMessage = (message: Json): ReadonlyArray<AgentSignal> => {
    const { id, method } = message
    if (method === undefined) return "result" in message || "error" in message ? turnReply(message) : unknown
    if (typeof method !== "string") return unknown
    if (id !== undefined) return request(id, method)
    if (CODEX_HARMLESS.has(method)) return []
    // Remote control would let another app drive this agent. Only "disabled" is accepted.
    if (method === "remoteControl/status/changed")
      return isObject(message.params) && message.params.status === "disabled" ? [] : unknown
    return isTurnMethod(method) ? turnNotification(message) : unknown
  }

  return {
    hello,
    turn: (turnId, input) => {
      current = { turnId, providerTurnId: null }
      early = []
      return turn(turnId, input)
    },
    decode: (text) => {
      const value = parse(text)
      switch (value?.kind) {
        case "ready":
          return ready(value)
        case "rpc":
          return isObject(value.message) ? codexMessage(value.message) : unknown
        default:
          return unknown
      }
    },
  }
}
