/**
 * M4: the adapter for agents reached through ACP (dsh, Antigravity). The bridge
 * (agents/acp-bridge.ts) speaks ACP with the official SDK and sends C3Code only these
 * lines, one JSON object each:
 *
 *   ready       { sessionId, tools: [], mcp: "connected" | "failed" }
 *   started     { turnId }                     the prompt was sent
 *   ended       { turnId, stopReason }         the prompt's response
 *   ask         { id, toolKind, title, command, files, cwd }   session/request_permission
 *   done        { id }                         an approved tool call finished
 *   unasked     { toolKind, title, input }     a tool call that ran without a request
 *   forbidden   { detail }                     a subagent, web fetch or other tool C3Code forbids
 *   self-continue { detail }                   output with no prompt in flight
 *
 * ACP agents are `cooperative` (v0.1-plan section 4): an agent decides itself which
 * actions it asks about. A change it made without asking is recorded here and found
 * again afterwards by comparing the worktree; it does not stop the team, because dsh in
 * `workspace-write` mode never asks for writes inside its workspace (ACP-FINDINGS 2.4).
 */
import {
  type Adapter,
  type AdapterOptions,
  type AgentSignal,
  approvalRequest,
  fault,
  line,
  parse,
  ready,
  unknown,
} from "./adapterKit.ts"
import type { ApprovalRequest, Capabilities, TurnOutcome } from "@c3code/contracts"
import type { Role } from "@c3code/contracts"
import { instructionsFor, turnText } from "../prompts.ts"

const forbidden = fault("forbidden-action")

/** ACP's stop reasons, as C3Code's turn outcomes. */
export const ACP_OUTCOMES: Readonly<Record<string, TurnOutcome>> = {
  end_turn: "completed",
  cancelled: "interrupted",
  max_tokens: "failed",
  max_turn_requests: "failed",
  refusal: "failed",
}

/** What kind of request an ACP tool kind is. */
export const kindOfAcpTool = (toolKind: unknown): ApprovalRequest["kind"] =>
  toolKind === "execute"
    ? "command"
    : toolKind === "edit" || toolKind === "delete" || toolKind === "move"
      ? "file-change"
      : "tool"

const permission = (id: string, behavior: "allow" | "deny" | "cancel") => line({ kind: "permission", id, behavior })

/**
 * ACP agents decide themselves what to ask about (`cooperative`). In v0.1 the only one is
 * dsh, as a worker (decision 4). C3Code starts each launch fresh rather than using
 * `session/resume`, so restart-resume is declared unsupported (release-plan 2.5, item 1).
 * ACP's permission outcome has no field for a note.
 */
export const ACP_CAPABILITIES: Capabilities = {
  resumesSession: false,
  midTurnMessages: "unsupported",
  approvalKinds: ["command", "file-change", "tool"],
  denyNoteInReply: false,
  gateStrength: "cooperative",
  roles: ["worker"],
}

export const acp = ({ access }: AdapterOptions = { access: "none" }): Adapter => {
  let current: string | null = null
  const asked = new Set<string>()
  const allowed = new Set<string>()

  return {
    hello: (h) =>
      line({
        kind: "hello",
        ...h,
        access: h.access ?? "none",
        instructions: instructionsFor(h.role as Role, h.access),
      }),
    turn: (turnId, input) => {
      current = turnId
      return line({ kind: "turn", turnId, text: turnText(input) })
    },
    // ACP has no field for a note: it goes as a message in the next turn (DENY_NOTE_IN_REPLY).
    answer: (key, approve) => {
      if (approve) allowed.add(key)
      return permission(key, approve ? "allow" : "deny")
    },
    cancel: (key) => permission(key, "cancel"),
    decode: (text): ReadonlyArray<AgentSignal> => {
      const value = parse(text)
      switch (value?.kind) {
        case "ready":
          return ready(value)
        case "started":
          if (value.turnId !== current || current === null) return fault("unexpected-turn")
          return [{ type: "started", turnId: current, providerTurnId: current }]
        case "ended": {
          const outcome = typeof value.stopReason === "string" ? ACP_OUTCOMES[value.stopReason] : undefined
          if (outcome === undefined) return unknown
          if (value.turnId !== current || current === null) return fault("unexpected-turn")
          const turnId = current
          current = null
          return [{ type: "ended", turnId, providerTurnId: turnId, outcome }]
        }
        case "ask": {
          const { id } = value
          if (typeof id !== "string" || asked.has(id)) return unknown
          if (access === "none") return [{ type: "approval", reply: permission(id, "deny") }]
          if (current === null)
            return [{ type: "approval", reply: permission(id, "deny") }, ...fault("unexpected-turn")]
          asked.add(id)
          const request = approvalRequest({
            kind: kindOfAcpTool(value.toolKind),
            tool: value.toolKind,
            command: value.command,
            cwd: value.cwd,
            reason: value.title,
            files: value.files,
          })
          return [{ type: "ask", key: id, request }]
        }
        case "done":
          if (typeof value.id !== "string") return unknown
          return allowed.has(value.id) ? [{ type: "done", key: value.id }] : forbidden
        case "unasked":
          return [
            {
              type: "unapproved",
              tool: typeof value.toolKind === "string" ? value.toolKind : "other",
              detail:
                [value.title, value.input]
                  .filter((v): v is string => typeof v === "string" && v !== "")
                  .join(": ")
                  .slice(0, 500) || null,
            },
          ]
        case "forbidden":
          return forbidden
        case "safeguard-missing":
          return fault("safeguard-missing")
        case "self-continue":
          return fault("unexpected-turn")
        default:
          return unknown
      }
    },
  }
}
