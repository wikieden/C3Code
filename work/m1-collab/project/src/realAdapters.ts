/**
 * Adapters for the real CLIs. C3Code does not talk to them directly: each runs
 * under a small bridge program (`agents/`), which C3Code starts and which passes
 * the CLI's own messages on, one JSON message per line:
 *
 *   bridge -> C3Code   {kind:"ready"}       MCP is connected and its tools were listed
 *                      {kind:"sdk"}         one Claude Agent SDK message, unchanged
 *                      {kind:"can-use-tool"} Claude asks whether it may use a tool
 *                      {kind:"rpc"}         one Codex app-server message, unchanged
 *   C3Code -> bridge   {kind:"hello"}       MCP address, C3Code credential and API key
 *                      {kind:"permission"}  the answer to can-use-tool: always deny
 *                      {kind:"reply"}       the answer to a Codex request: always deny
 *                      {kind:"turn"}        not supported yet (R0 sends no turns)
 *
 * R0 STAGE: turns are not implemented. Any message that belongs to a turn is
 * unexpected, because C3Code has not started one.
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

const unexpectedTurn = fault("unexpected-turn")

const turn = (turnId: string, input: unknown) => line({ kind: "turn", turnId, input })

/** Claude Agent SDK message types that only appear during a turn. */
const CLAUDE_TURN_TYPES: ReadonlySet<string> = new Set([
  "system",
  "assistant",
  "user",
  "result",
  "stream_event",
  "tool_progress",
  "tool_use_summary",
])

export const claude = (): Adapter => ({
  hello: (hello) => line({ kind: "hello", ...hello }),
  turn,
  decode: (text) => {
    const value = parse(text)
    switch (value?.kind) {
      case "ready":
        return ready(value)
      case "can-use-tool":
        return typeof value.id === "string"
          ? [{ type: "approval", reply: line({ kind: "permission", id: value.id, behavior: "deny" }) }]
          : unknown
      case "sdk": {
        const type = isObject(value.message) ? value.message.type : undefined
        return typeof type === "string" && CLAUDE_TURN_TYPES.has(type) ? unexpectedTurn : unknown
      }
      default:
        return unknown
    }
  },
})

const DENIED = "C3Code does not allow this."

/** How to refuse each request Codex 0.172.0 can send (`ServerRequest.json`). */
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

/** Notifications that change nothing C3Code tracks. Everything else is checked. */
const CODEX_HARMLESS: ReadonlySet<string> = new Set([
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

const isTurnMethod = (method: string) =>
  method.startsWith("turn/") ||
  method.startsWith("item/") ||
  method.startsWith("hook/") ||
  method === "serverRequest/resolved"

const isRequestId = (id: unknown) => typeof id === "string" || (typeof id === "number" && Number.isInteger(id))

const reply = (body: Json): AgentSignal => ({ type: "approval", reply: line({ kind: "reply", message: body }) })

const codexMessage = (message: Json): ReadonlyArray<AgentSignal> => {
  const { id, method } = message
  if (typeof method !== "string") return unknown
  if (id !== undefined) {
    if (!isRequestId(id)) return unknown
    if (Object.hasOwn(CODEX_DENIALS, method)) return [reply({ id, result: CODEX_DENIALS[method] })]
    if (Object.hasOwn(CODEX_UNSUPPORTED, method)) {
      const result = CODEX_UNSUPPORTED[method]
      const body = result == null ? { id, error: { code: -32000, message: DENIED } } : { id, result }
      return [reply(body), ...fault("unsupported-request")]
    }
    return [reply({ id, error: { code: -32601, message: DENIED } }), ...unknown]
  }
  if (CODEX_HARMLESS.has(method)) return []
  // Remote control would let another app drive this agent. Only "disabled" is accepted.
  if (method === "remoteControl/status/changed")
    return isObject(message.params) && message.params.status === "disabled" ? [] : unknown
  return isTurnMethod(method) ? unexpectedTurn : unknown
}

export const codex = (): Adapter => ({
  hello: (hello) => line({ kind: "hello", ...hello }),
  turn,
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
})
