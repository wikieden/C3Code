/**
 * Turns each simulated provider's messages into signals C3Code understands, one
 * JSON message per line. Formats and timing differ on purpose. They are NOT
 * Claude's or Codex's protocol, but cover the same kinds of cases:
 *   sim-a  matches a turn to the id C3Code sent, and results list the ids they answer
 *   sim-b  creates its own turn ids, and can send turn events before its reply
 *
 * Each launch has its own adapter. Anything it does not recognize is a fault:
 * only messages listed here as harmless are ignored.
 */
import type { FaultReason, Provider, TurnOutcome } from "./contracts.ts"

export interface Hello {
  readonly mcpUrl: string
  readonly token: string
  readonly role: string
  /** The session to resume after a relaunch. */
  readonly resume: string | null
}

export type AgentSignal =
  | { readonly type: "ready"; readonly sessionId: string; readonly tools: ReadonlyArray<string> }
  | { readonly type: "started"; readonly turnId: string; readonly providerTurnId: string }
  | {
      readonly type: "ended"
      readonly turnId: string
      readonly providerTurnId: string | null
      readonly outcome: TurnOutcome
    }
  /** The agent wants approval for something. C3Code sends `reply`, which always denies it. */
  | { readonly type: "approval"; readonly reply: string }
  | { readonly type: "fault"; readonly reason: FaultReason }

export interface Adapter {
  readonly hello: (hello: Hello) => string
  /** Records the turn before its text is sent, so a fast reply is never unexpected. */
  readonly turn: (turnId: string, input: unknown) => string
  readonly decode: (line: string) => ReadonlyArray<AgentSignal>
}

const line = (value: unknown) => `${JSON.stringify(value)}\n`
const fault = (reason: FaultReason): ReadonlyArray<AgentSignal> => [{ type: "fault", reason }]
const unknown = fault("unknown-message")

type Json = Readonly<Record<string, unknown>>
const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value)
const isStrings = (value: unknown): value is ReadonlyArray<string> =>
  Array.isArray(value) && value.every((item) => typeof item === "string")

const parse = (text: string): Json | null => {
  try {
    const value: unknown = JSON.parse(text)
    return isObject(value) ? value : null
  } catch {
    return null
  }
}

const ready = (value: Json): ReadonlyArray<AgentSignal> => {
  const { sessionId, mcp, tools } = value
  if (typeof sessionId !== "string" || sessionId === "" || !isStrings(tools)) return unknown
  if (mcp !== "connected") return mcp === "failed" ? fault("mcp-not-connected") : unknown
  return [{ type: "ready", sessionId, tools }]
}

const simA = (): Adapter => {
  let current: string | null = null
  const past = new Set<string>()
  const outcomes: Readonly<Record<string, TurnOutcome>> = {
    success: "completed",
    error: "failed",
    interrupted: "interrupted",
  }
  return {
    hello: (hello) => line({ type: "hello", ...hello }),
    turn: (turnId, input) => {
      current = turnId
      return line({ type: "turn", uuid: turnId, input })
    },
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
        case "can-use-tool":
          return typeof value.id === "string"
            ? [{ type: "approval", reply: line({ type: "permission", id: value.id, behavior: "deny" }) }]
            : unknown
        default:
          return unknown
      }
    },
  }
}

const simB = (): Adapter => {
  let current: { readonly turnId: string; providerTurnId: string | null } | null = null
  /** Turn events that arrived before the reply that gives the provider's turn id. */
  let early: Array<Json> = []
  const past = new Set<string>()
  const pastRequests = new Set<string>()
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
    hello: (hello) => line({ method: "initialize", params: hello }),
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
        case "item/requestApproval":
          return typeof value.id === "string"
            ? [{ type: "approval", reply: line({ id: value.id, result: { decision: "decline" } }) }]
            : unknown
        default:
          return unknown
      }
    },
  }
}

const ADAPTERS: Readonly<Record<Provider, () => Adapter>> = { "sim-a": simA, "sim-b": simB }

export const makeAdapter = (provider: Provider): Adapter => ADAPTERS[provider]()
