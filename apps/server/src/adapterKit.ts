/**
 * Shared by every adapter: the start message, the signals C3Code understands,
 * and small helpers for reading one JSON message per line.
 */
import type { ApprovalRequest, FaultReason, TurnOutcome } from "@c3code/contracts"

/**
 * What a launch may do besides calling C3Code's tools. "none" is M1: no tools, and every
 * request is denied at once. "worker-tools" is M3: a worker may read, edit files and run
 * commands in its worktree, and each request that its CLI asks about goes to the user.
 */
export type Access = "none" | "worker-tools"

export interface AdapterOptions {
  readonly access: Access
}

/** Claude Code tools a worker has in M3 (plan 2.1). Every other built-in stays off. */
export const WORKER_READ_TOOLS: ReadonlyArray<string> = ["Glob", "Grep", "Read"]
export const WORKER_WRITE_TOOLS: ReadonlyArray<string> = ["Bash", "Edit", "Write"]
export const WORKER_TOOLS: ReadonlyArray<string> = [...WORKER_READ_TOOLS, ...WORKER_WRITE_TOOLS]

/** What kind of request a Claude-style tool name is. */
export const kindOfTool = (tool: string): ApprovalRequest["kind"] =>
  tool === "Bash" ? "command" : tool === "Edit" || tool === "Write" ? "file-change" : "tool"

const cut = (value: unknown, max = 4000): string | null =>
  typeof value === "string" && value !== "" ? value.slice(0, max) : null

/** Builds a request from loose fields, keeping only strings and cutting long ones. */
export const approvalRequest = (fields: {
  readonly kind: ApprovalRequest["kind"]
  readonly tool?: unknown
  readonly command?: unknown
  readonly cwd?: unknown
  readonly reason?: unknown
  readonly files?: unknown
}): ApprovalRequest => ({
  kind: fields.kind,
  tool: cut(fields.tool),
  command: cut(fields.command),
  cwd: cut(fields.cwd),
  reason: cut(fields.reason),
  files: Array.isArray(fields.files)
    ? fields.files.flatMap((f) => (typeof f === "string" ? [f.slice(0, 1000)] : [])).slice(0, 50)
    : null,
})

export interface Hello {
  readonly mcpUrl: string
  readonly token: string
  readonly role: string
  /** The session to resume after a relaunch. */
  readonly resume: string | null
  /** The provider's API key, for the real CLIs only. Sent only on stdin, never logged. */
  readonly secret: string | null
  /** Absent means "none", as in M1. */
  readonly access?: Access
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
  /** The agent asks to do something (M3). It waits until C3Code sends `answer` or `cancel`. */
  | { readonly type: "ask"; readonly key: string; readonly request: ApprovalRequest }
  /** An approved action finished. */
  | { readonly type: "done"; readonly key: string }
  /** The agent read something without asking, which its CLI allows. Recorded, not stopped. */
  | { readonly type: "unapproved"; readonly tool: string; readonly detail: string | null }

export interface Adapter {
  readonly hello: (hello: Hello) => string
  /** Records the turn before its text is sent, so a fast reply is never unexpected. */
  readonly turn: (turnId: string, input: unknown) => string
  readonly decode: (line: string) => ReadonlyArray<AgentSignal>
  /**
   * The reply to an `ask`. The adapter remembers what was approved, so an action that
   * finishes without approval stops the team.
   */
  readonly answer: (key: string, approve: boolean, note: string | null) => string
  /** Withdraws an `ask` that nobody answered, because the team is stopping. */
  readonly cancel: (key: string) => string
}

/** The note an agent gets when the user declined without writing one. */
export const DECLINED = "The user declined this request."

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

/** Codex-style command actions that only read. */
const READ_ACTIONS: ReadonlySet<string> = new Set(["read", "listFiles", "search"])
export const onlyReads = (actions: unknown) =>
  Array.isArray(actions) &&
  actions.length > 0 &&
  actions.every((a) => isObject(a) && typeof a.type === "string" && READ_ACTIONS.has(a.type))
