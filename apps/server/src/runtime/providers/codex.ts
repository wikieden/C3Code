/**
 * Codex in the chat runtime: its bridge is agents/codex-bridge.ts, its adapter
 * runtime/chat/realAdapters.ts. Only what Codex really does is declared (ARCHITECTURE-PLAN.md
 * 2.1 rule 4). In the chat runtime Codex's app server waits for C3Code's answer to each
 * request, so the gate is "full"; the terminal runtime (Orca route) cannot hold Codex's
 * approvals and must not declare this.
 */
import type { Capabilities } from "@c3code/contracts"
import { realpathSync } from "node:fs"
import { type TerminalProgram, withTask } from "../terminal/program.ts"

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

/**
 * O3: Codex in a terminal, with the user's own login. Full access is its flag that skips
 * approvals and its sandbox. Ask access names Codex's asking policy and its worktree sandbox
 * on every start, so the user's own Codex settings (for example `approval_policy = "never"`)
 * cannot turn it into no asking. The worker's folder is trusted for this run only (`-c`), as the
 * chat runtime does, so nothing is written to the user's Codex settings and Codex does not
 * ask whether to trust it.
 */
export const CODEX_TERMINAL: TerminalProgram = {
  args: ({ access, cwd, text }) =>
    withTask(
      [
        "-c",
        // The folder as given and as Codex resolves it (on macOS, /var is /private/var).
        `projects={${[...new Set([cwd, realOrSame(cwd)])].map((f) => `${JSON.stringify(f)}={trust_level="trusted"}`).join(",")}}`,
        ...(access === "full"
          ? ["--dangerously-bypass-approvals-and-sandbox"]
          : ["--ask-for-approval", "on-request", "--sandbox", "workspace-write"]),
      ],
      text,
    ),
  typedLead: null,
  extraEnterMs: 1200,
}

const realOrSame = (path: string) => {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}
