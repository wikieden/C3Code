/**
 * Codex in the chat runtime: its bridge is agents/codex-bridge.ts, its adapter
 * runtime/chat/realAdapters.ts. Only what Codex really does is declared (ARCHITECTURE-PLAN.md
 * 2.1 rule 4). In the chat runtime Codex's app server waits for C3Code's answer to each
 * request, so the gate is "full"; the terminal runtime (Orca route) cannot hold Codex's
 * approvals and must not declare this.
 */
import type { Capabilities } from "@c3code/contracts"

/** Codex asks by item; its `decline` has no field for a note, so the note is the next message. */
export const CODEX_CAPABILITIES: Capabilities = {
  resumesSession: false,
  midTurnMessages: "unused",
  approvalKinds: ["command", "file-change"],
  denyNoteInReply: false,
  gateStrength: "full",
  roles: ["lead", "worker", "reviewer"],
}

/** The name Codex gives its own built-in MCP server in tool-call items. */
export const CODEX_OWN_SERVER = "codex"

/** Codex's own MCP tools that only list the connected servers' resources. */
export const CODEX_LISTINGS: ReadonlySet<string> = new Set(["list_mcp_resources", "list_mcp_resource_templates"])
