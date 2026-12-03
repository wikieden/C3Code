/**
 * Turns C3Code's turns into each simulated provider's message format, one JSON
 * message per line. The formats and timing differ on purpose, to show that the
 * collaboration rules do not depend on them. They are NOT Claude's or Codex's protocol.
 */
import type { Provider } from "./contracts.ts"

export interface Hello {
  readonly mcpUrl: string
  readonly token: string
  readonly role: string
}

export type AgentSignal = { readonly type: "started" | "completed"; readonly turnId: string }

export interface Adapter {
  readonly hello: (hello: Hello) => string
  readonly turn: (turnId: string, input: unknown) => string
  readonly decode: (line: string) => AgentSignal | null
}

const line = (value: unknown) => `${JSON.stringify(value)}\n`

const parse = (text: string): Record<string, unknown> | null => {
  try {
    const value: unknown = JSON.parse(text)
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/** Event format: the agent reports when a turn starts and ends. */
const simA: Adapter = {
  hello: (hello) => line({ type: "hello", ...hello }),
  turn: (turnId, input) => line({ type: "turn", turnId, input }),
  decode: (text) => {
    const value = parse(text)
    if (value === null || typeof value.turnId !== "string") return null
    return value.event === "started" || value.event === "completed" ? { type: value.event, turnId: value.turnId } : null
  },
}

/** Request format: a delayed reply confirms the turn, and a notification ends it. */
const simB: Adapter = {
  hello: (hello) => line({ method: "initialize", params: hello }),
  turn: (turnId, input) => line({ id: turnId, method: "turn/start", params: { input } }),
  decode: (text) => {
    const value = parse(text)
    if (value === null) return null
    if (typeof value.id === "string" && "result" in value) return { type: "started", turnId: value.id }
    const params = value.params as { readonly turnId?: unknown } | undefined
    return value.method === "turn/completed" && typeof params?.turnId === "string"
      ? { type: "completed", turnId: params.turnId }
      : null
  },
}

export const ADAPTERS: Readonly<Record<Provider, Adapter>> = { "sim-a": simA, "sim-b": simB }
