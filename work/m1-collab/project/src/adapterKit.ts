/**
 * Shared by every adapter: the start message, the signals C3Code understands,
 * and small helpers for reading one JSON message per line.
 */
import type { FaultReason, TurnOutcome } from "./contracts.ts"

export interface Hello {
  readonly mcpUrl: string
  readonly token: string
  readonly role: string
  /** The session to resume after a relaunch. */
  readonly resume: string | null
  /** The provider's API key, for the real CLIs only. Sent only on stdin, never logged. */
  readonly secret: string | null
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

export const line = (value: unknown) => `${JSON.stringify(value)}\n`
export const fault = (reason: FaultReason): ReadonlyArray<AgentSignal> => [{ type: "fault", reason }]
export const unknown = fault("unknown-message")

export type Json = Readonly<Record<string, unknown>>
export const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value)
export const isStrings = (value: unknown): value is ReadonlyArray<string> =>
  Array.isArray(value) && value.every((item) => typeof item === "string")

export const parse = (text: string): Json | null => {
  try {
    const value: unknown = JSON.parse(text)
    return isObject(value) ? value : null
  } catch {
    return null
  }
}

export const ready = (value: Json): ReadonlyArray<AgentSignal> => {
  const { sessionId, mcp, tools } = value
  if (typeof sessionId !== "string" || sessionId === "" || !isStrings(tools)) return unknown
  if (mcp !== "connected") return mcp === "failed" ? fault("mcp-not-connected") : unknown
  return [{ type: "ready", sessionId, tools }]
}
