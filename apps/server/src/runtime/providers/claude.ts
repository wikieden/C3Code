/**
 * Claude Code in the chat runtime: its bridge is agents/claude-bridge.ts, its adapter
 * runtime/chat/realAdapters.ts. Only what Claude really does is declared (ARCHITECTURE-PLAN.md
 * 2.1 rule 4).
 */
import type { Capabilities } from "@c3code/contracts"
import { type TerminalProgram, withTask } from "../terminal/program.ts"

/**
 * Claude asks C3Code before each tool its settings send to the permission callback, and the
 * reply can carry the user's note. C3Code starts a new session after a stop or restart
 * (M1 report 10.3, item 1), so it does not resume.
 */
export const CLAUDE_CAPABILITIES: Capabilities = {
  resumesSession: false,
  midTurnMessages: "unused",
  approvalKinds: ["command", "file-change"],
  denyNoteInReply: true,
  gateStrength: "full",
  roles: ["lead", "worker", "reviewer"],
}

/**
 * O3: Claude Code in a terminal, with the user's own login. Full access is its
 * `bypassPermissions` mode; the first time, Claude asks the user once in the terminal to
 * accept it, and it asks whether to trust each new folder (C3Code writes nothing into
 * Claude's own settings for it).
 */
export const CLAUDE_TERMINAL: TerminalProgram = {
  args: ({ access, text }) => withTask(access === "full" ? ["--permission-mode", "bypassPermissions"] : [], text),
  typedLead: "Read the messages from C3Code I paste below and act on them: ",
  extraEnterMs: null,
}
