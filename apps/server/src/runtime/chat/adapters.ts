/**
 * Turns each simulated provider's messages into signals C3Code understands, one
 * JSON message per line. Formats and timing differ on purpose. They are NOT
 * Claude's or Codex's protocol, but cover the same kinds of cases:
 *   sim-a  matches a turn to the id C3Code sent, and results list the ids they answer.
 *          Like Claude, it asks by tool name, and a declined reply carries the note.
 *   sim-b  creates its own turn ids, and can send turn events before its reply.
 *          Like Codex, it asks by item, and a declined reply has no note.
 *
 * Each launch has its own adapter. Anything it does not recognize is a fault:
 * only messages listed here as harmless are ignored.
 */
import {
  type Adapter,
  type AdapterOptions,
  type AgentSignal,
  approvalRequest,
  DECLINED,
  fault,
  kindOfTool,
  onlyReads,
  WORKER_READ_TOOLS,
  WORKER_WRITE_TOOLS,
  isObject,
  isStrings,
  type Json,
  line,
  parse,
  ready,
  unknown,
} from "./adapterKit.ts"
import type { Capabilities, NoticeId, Provider, TurnOutcome } from "@c3code/contracts"
import { ACP_CAPABILITIES, acp } from "./acpAdapter.ts"
import { checkDshProgram } from "../providers/dsh.ts"
import { CLAUDE_CAPABILITIES, CODEX_CAPABILITIES, claude, codex } from "./realAdapters.ts"

export type { Access, Adapter, AdapterOptions, AgentSignal, Hello } from "./adapterKit.ts"

const forbidden = fault("forbidden-action")

const simA = ({ access }: AdapterOptions): Adapter => {
  let current: string | null = null
  const past = new Set<string>()
  /** Requests asked in this launch, and those the user approved. */
  const asked = new Set<string>()
  const allowed = new Set<string>()
  const outcomes: Readonly<Record<string, TurnOutcome>> = {
    success: "completed",
    error: "failed",
    interrupted: "interrupted",
  }
  return {
    // Only these fields: a simulated agent never gets an API key.
    hello: ({ mcpUrl, token, role, resume }) => line({ type: "hello", mcpUrl, token, role, resume, access }),
    turn: (turnId, input) => {
      current = turnId
      return line({ type: "turn", uuid: turnId, input })
    },
    answer: (key, approve, note) => {
      if (approve) allowed.add(key)
      return line({ type: "permission", id: key, behavior: approve ? "allow" : "deny", message: note ?? DECLINED })
    },
    cancel: (key) => line({ type: "permission", id: key, behavior: "deny", message: "The team was stopped." }),
    decode: (text) => {
      const value = parse(text)
      switch (value?.event) {
        case "ready":
          return ready(value)
        case "text":
          return []
        case "replay":
          if (typeof value.uuid !== "string") return unknown
          if (value.uuid === current) return [{ type: "started", turnId: current, providerTurnId: current }]
          return past.has(value.uuid) ? [] : fault("unexpected-turn")
        case "result": {
          const { answers, subtype } = value
          const outcome =
            typeof subtype === "string" && Object.hasOwn(outcomes, subtype) ? outcomes[subtype] : undefined
          if (!isStrings(answers) || outcome === undefined) return unknown
          // A repeated result can only name earlier turns. Any other result is unexpected.
          if (answers.length > 0 && answers.every((id) => past.has(id))) return []
          if (current === null || answers.length !== 1 || answers[0] !== current) return fault("unexpected-turn")
          const turnId = current
          past.add(turnId)
          current = null
          return [{ type: "ended", turnId, providerTurnId: turnId, outcome }]
        }
        case "can-use-tool": {
          if (typeof value.id !== "string") return unknown
          if (access === "none") {
            return [{ type: "approval", reply: line({ type: "permission", id: value.id, behavior: "deny" }) }]
          }
          const { id, tool, input } = value
          if (typeof tool !== "string" || !isObject(input) || asked.has(id)) return unknown
          if (current === null) return fault("unexpected-turn")
          asked.add(id)
          const request = approvalRequest({
            kind: kindOfTool(tool),
            tool,
            command: input.command,
            cwd: value.cwd,
            reason: input.description,
            files: typeof input.file_path === "string" ? [input.file_path] : null,
          })
          return [{ type: "ask", key: id, request }]
        }
        case "tool-result": {
          const { id, tool } = value
          if (access === "none" || typeof tool !== "string") return unknown
          if (current === null) return fault("unexpected-turn")
          if (typeof id === "string" && asked.has(id)) {
            // A declined action that ran anyway.
            return allowed.has(id) ? [{ type: "done", key: id }] : forbidden
          }
          if (WORKER_READ_TOOLS.includes(tool)) {
            return [{ type: "unapproved", tool, detail: typeof value.path === "string" ? value.path : null }]
          }
          return WORKER_WRITE_TOOLS.includes(tool) ? forbidden : unknown
        }
        default:
          return unknown
      }
    },
  }
}

const simB = ({ access }: AdapterOptions): Adapter => {
  let current: { readonly turnId: string; providerTurnId: string | null } | null = null
  /** Turn events that arrived before the reply that gives the provider's turn id. */
  let early: Array<Json> = []
  const past = new Set<string>()
  const pastRequests = new Set<string>()
  /** The item each request is about, and the requests the user approved. */
  const items = new Map<string, string>()
  const allowed = new Set<string>()
  const outcomes: Readonly<Record<string, TurnOutcome>> = {
    completed: "completed",
    failed: "failed",
    interrupted: "interrupted",
  }

  const turnEvent = (value: Json): ReadonlyArray<AgentSignal> => {
    const turn = isObject(value.params) ? value.params.turn : undefined
    if (!isObject(turn) || typeof turn.id !== "string" || typeof turn.status !== "string") return unknown
    const outcome = Object.hasOwn(outcomes, turn.status) ? outcomes[turn.status] : undefined
    if (value.method === "turn/started" ? turn.status !== "inProgress" : outcome === undefined) return unknown
    if (past.has(turn.id)) return []
    if (current !== null && current.providerTurnId === null) {
      early.push(value)
      // One turn has only a start and an end.
      return early.length <= 2 ? [] : fault("unexpected-turn")
    }
    if (current === null || current.providerTurnId !== turn.id) return fault("unexpected-turn")
    const { turnId } = current
    if (outcome === undefined) return [{ type: "started", turnId, providerTurnId: turn.id }]
    past.add(turn.id)
    pastRequests.add(turnId)
    current = null
    return [{ type: "ended", turnId, providerTurnId: turn.id, outcome }]
  }

  const reply = (value: Json): ReadonlyArray<AgentSignal> => {
    if (typeof value.id === "string" && pastRequests.has(value.id)) return []
    if (current === null || value.id !== current.turnId) return fault("unexpected-turn")
    const { turnId } = current
    if ("error" in value) {
      // It refused to start this turn, so there must be no events for one.
      if (current.providerTurnId !== null || early.length > 0) return fault("unexpected-turn")
      pastRequests.add(turnId)
      current = null
      return [{ type: "ended", turnId, providerTurnId: null, outcome: "failed" }]
    }
    const turn = isObject(value.result) ? value.result.turn : undefined
    if (!isObject(turn) || typeof turn.id !== "string") return unknown
    if (current.providerTurnId !== null) {
      return current.providerTurnId === turn.id ? [] : fault("unexpected-turn")
    }
    if (past.has(turn.id)) return fault("unexpected-turn")
    current.providerTurnId = turn.id
    const waiting = early
    early = []
    return [{ type: "started", turnId, providerTurnId: turn.id }, ...waiting.flatMap(turnEvent)]
  }

  return {
    hello: ({ mcpUrl, token, role, resume }) =>
      line({ method: "initialize", params: { mcpUrl, token, role, resume, access } }),
    answer: (key, approve) => {
      if (approve) allowed.add(key)
      return line({ id: key, result: { decision: approve ? "accept" : "decline" } })
    },
    cancel: (key) => line({ id: key, result: { decision: "cancel" } }),
    turn: (turnId, input) => {
      current = { turnId, providerTurnId: null }
      early = []
      return line({ id: turnId, method: "turn/start", params: { input } })
    },
    decode: (text) => {
      const value = parse(text)
      if (value === null) return unknown
      if (value.method === undefined) return "result" in value || "error" in value ? reply(value) : unknown
      switch (value.method) {
        case "initialized":
          return isObject(value.params) ? ready(value.params) : unknown
        case "item/text/delta":
          return []
        case "turn/started":
        case "turn/completed":
          return turnEvent(value)
        case "item/requestApproval": {
          if (typeof value.id !== "string") return unknown
          if (access === "none") {
            return [{ type: "approval", reply: line({ id: value.id, result: { decision: "decline" } }) }]
          }
          const params = isObject(value.params) ? value.params : {}
          const { itemId, kind } = params
          if (typeof itemId !== "string" || (kind !== "command" && kind !== "fileChange") || items.has(value.id)) {
            return unknown
          }
          if (current === null) return fault("unexpected-turn")
          items.set(value.id, itemId)
          const request = approvalRequest({
            kind: kind === "command" ? "command" : "file-change",
            command: params.command,
            cwd: params.cwd,
            reason: params.reason,
            files: params.files,
          })
          return [{ type: "ask", key: value.id, request }]
        }
        case "item/completed": {
          const item = isObject(value.params) ? value.params.item : undefined
          if (access === "none" || !isObject(item) || typeof item.id !== "string") return unknown
          if (item.type !== "commandExecution" && item.type !== "fileChange") return unknown
          if (current === null) return fault("unexpected-turn")
          const key = [...items].find(([, itemId]) => itemId === item.id)?.[0]
          if (key !== undefined) return allowed.has(key) ? [{ type: "done", key }] : forbidden
          // A command its sandbox allows without asking, which only reads.
          if (item.type === "commandExecution" && onlyReads(item.commandActions)) {
            return [
              { type: "unapproved", tool: "command", detail: typeof item.command === "string" ? item.command : null },
            ]
          }
          return forbidden
        }
        default:
          return unknown
      }
    },
  }
}

/**
 * The simulated agents can be every role and resume their sessions. sim-a puts the note in
 * a declined reply, like Claude; sim-b cannot, like Codex.
 */
const simCapabilities = (denyNoteInReply: boolean): Capabilities => ({
  resumesSession: true,
  midTurnMessages: "unused",
  approvalKinds: ["command", "file-change"],
  denyNoteInReply,
  gateStrength: "full",
  roles: ["lead", "worker", "reviewer"],
})

/**
 * Each provider's adapter and what it declares. This is the only table keyed by provider
 * name; the rules and the supervisor read the declared capabilities, never the name.
 */
export interface AdapterEntry {
  readonly make: (options: AdapterOptions) => Adapter
  readonly capabilities: Capabilities
  /** How long a stop waits for the bridge to close its agent before signalling its processes. */
  readonly closeGraceMs: number
  /** Why this program must not be started, or null. Checked before every launch. */
  readonly preflight?: (program: ProgramConfig) => string | null
  /**
   * M7: what the user must be told before it starts, as fixed codes (contracts NoticeId).
   * Claude and Codex declare none: a subagent's message is refused as a forbidden action
   * (realAdapters.ts), and Codex runs with `multi_agent = false` (agents/codexConfig.ts).
   */
  readonly notices: ReadonlyArray<NoticeId>
}

export interface ProgramConfig {
  readonly command: string
  readonly args: ReadonlyArray<string>
}

export const ADAPTERS: Readonly<Record<Provider, AdapterEntry>> = {
  "sim-a": { make: simA, capabilities: simCapabilities(true), closeGraceMs: 0, notices: [] },
  "sim-b": { make: simB, capabilities: simCapabilities(false), closeGraceMs: 0, notices: [] },
  claude: { make: claude, capabilities: CLAUDE_CAPABILITIES, closeGraceMs: 0, notices: [] },
  // Codex deletes its MCP session as it closes; its credential must still work until then.
  codex: { make: codex, capabilities: CODEX_CAPABILITIES, closeGraceMs: 5_000, notices: [] },
  // The ACP bridge cancels the prompt, closes the session and ends dsh (up to a few seconds).
  // M4 plan 2: its sandbox does not limit the network, it asks before every command and
  // write, and what it sends goes to DeepSeek.
  dsh: {
    make: acp,
    capabilities: ACP_CAPABILITIES,
    closeGraceMs: 10_000,
    preflight: checkDshProgram,
    notices: ["cooperative-gate", "network-not-sandboxed", "every-action-asks", "content-to-deepseek"],
  },
}

/**
 * M7: why a provider cannot be used, as a fixed code, or null. A preflight refusal about
 * the program's own version is "wrong-version"; any other is a missing safeguard.
 */
export const unavailableReason = (
  provider: Provider,
  program: ProgramConfig | undefined,
): "not-configured" | "safeguard-missing" | "wrong-version" | null => {
  if (program === undefined) return "not-configured"
  const refused = ADAPTERS[provider].preflight?.(program) ?? null
  if (refused === null) return null
  return /^dsh \S+ is not the tested version/.test(refused) ? "wrong-version" : "safeguard-missing"
}

export const makeAdapter = (provider: Provider, options: AdapterOptions = { access: "none" }): Adapter =>
  ADAPTERS[provider].make(options)

/**
 * The capabilities `decide` uses. A test may override a provider's, to show that behavior
 * follows the declaration and not the name.
 */
export const capabilitiesOf =
  (overrides: Readonly<Partial<Record<Provider, Capabilities>>> = {}) =>
  (provider: Provider): Capabilities =>
    overrides[provider] ?? ADAPTERS[provider].capabilities
