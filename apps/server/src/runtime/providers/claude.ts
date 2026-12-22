/**
 * Claude Code in the chat runtime: its bridge is agents/claude-bridge.ts, its adapter
 * runtime/chat/realAdapters.ts. Only what Claude really does is declared (ARCHITECTURE-PLAN.md
 * 2.1 rule 4).
 */
import type { ApprovalRequest, Capabilities, HookFact } from "@c3code/contracts"
import { homedir } from "node:os"
import { join } from "node:path"
import type { HookAsk } from "../../app/terminalWatch.ts"
import { ASKING_HOOK_TIMEOUT_S } from "../../infra/hooks/script.ts"
import { approvalRequest } from "../chat/adapterKit.ts"
import { field, type HookDefinition, hookReply, inputText, toolInput } from "../terminal/hooks.ts"
import { type TerminalProgram, withTask } from "../terminal/program.ts"

/**
 * Claude asks C3Code before each tool its settings send to the permission callback, and the
 * reply can carry the user's note. C3Code starts a new session after a stop or restart
 * (M1 report 10.3, item 1), so it does not resume.
 */
export const CLAUDE_CAPABILITIES: Capabilities = {
  resumesSession: false,
  midTurnMessages: "unused",
  approvalKinds: ["command", "file-change", "tool"],
  denyNoteInReply: true,
  gateStrength: "full",
  roles: ["lead", "worker", "reviewer", "solo"],
}

/** Claude's tools that ask the user something; their permission question is that question. */
const ASKING_TOOLS: ReadonlySet<string> = new Set(["AskUserQuestion", "ExitPlanMode"])

/**
 * O4: what one call of Claude Code's hook means (its hooks reference, 2.1.337). A call with an
 * `agent_id` is from a subagent: its questions open in this terminal, but its work is not the
 * turn. `Interrupt` is the only call after Esc, and needs 2.1.335.
 */
export const claudeHookFact = (payload: unknown): HookFact | null => {
  const session = field(payload, "session_id")
  if (session === null) return null
  const prompt = field(payload, "prompt_id")
  const tool = field(payload, "tool_name")
  const subagent = field(payload, "agent_id") !== null
  const asks = tool !== null && ASKING_TOOLS.has(tool)
  switch (field(payload, "hook_event_name")) {
    case "SessionStart": {
      const source = field(payload, "source")
      return { _tag: "Session", session, switched: source !== "startup" && source !== "compact" }
    }
    case "SessionEnd":
      return { _tag: "SessionEnd", session }
    case "UserPromptSubmit":
      return subagent ? null : { _tag: "Prompt", session, prompt }
    case "PreToolUse":
      if (asks) return { _tag: "Ask", session, waitingFor: "question", tool }
      return subagent ? null : { _tag: "ToolStart", session, closes: false }
    case "PermissionRequest":
      return { _tag: "Ask", session, waitingFor: asks ? "question" : "permission", tool }
    case "PostToolUse":
    case "PostToolUseFailure":
      return { _tag: "ToolEnd", session, tool }
    case "PostToolBatch":
      return subagent ? null : { _tag: "ToolEnd", session, tool: null }
    case "Elicitation":
      return { _tag: "Ask", session, waitingFor: "question", tool: null }
    case "ElicitationResult":
      return { _tag: "ToolEnd", session, tool: null }
    case "Stop":
      return subagent ? null : { _tag: "TurnEnd", session, prompt, outcome: "completed" }
    case "StopFailure":
      return subagent ? null : { _tag: "TurnEnd", session, prompt, outcome: "failed" }
    case "Interrupt":
      return { _tag: "TurnEnd", session, prompt, outcome: "interrupted" }
    case "Notification":
      // Said a minute after Claude went idle: if the turn is still open here, its end was missed.
      return field(payload, "notification_type") === "idle_prompt"
        ? { _tag: "TurnEnd", session, prompt: null, outcome: "interrupted" }
        : null
    default:
      return null
  }
}

/** Claude's tools that run a shell command the user can read. */
const COMMAND_TOOLS: ReadonlySet<string> = new Set(["Bash", "Monitor"])
const FILE_TOOLS: ReadonlySet<string> = new Set(["Edit", "MultiEdit", "NotebookEdit", "Write"])

/** O6: the action of a call, as the user sees it. */
export const claudeAction = (payload: unknown): ApprovalRequest | null => {
  const tool = field(payload, "tool_name")
  const input = toolInput(payload)
  if (tool === null || input === null) return null
  const kind = COMMAND_TOOLS.has(tool) ? "command" : FILE_TOOLS.has(tool) ? "file-change" : "tool"
  const file = input.file_path ?? input.notebook_path
  return approvalRequest({
    kind,
    tool,
    command: kind === "command" ? input.command : kind === "tool" ? inputText(input) : null,
    cwd: field(payload, "cwd"),
    reason: input.description,
    files: typeof file === "string" ? [file] : null,
  })
}

/**
 * O6 (tried on Claude Code 2.1.352): while its `PermissionRequest` hook runs, Claude already
 * shows the same question in the terminal, and the first answer counts. `PreToolUse` can allow
 * or refuse a command in every permission mode, and one it allows is not asked about again.
 * In its auto mode Claude calls `PermissionRequest` only when it is about to ask the user
 * (its hooks reference), so what its classifier decides is no question here.
 * Questions that need more than yes or no stay in the terminal.
 */
export const claudeHookAsk = (payload: unknown): HookAsk | null => {
  const tool = field(payload, "tool_name")
  const session = field(payload, "session_id")
  const request = claudeAction(payload)
  if (request === null || session === null || (tool !== null && ASKING_TOOLS.has(tool))) return null
  switch (field(payload, "hook_event_name")) {
    case "PermissionRequest":
      return { _tag: "Question", open: true, forUser: true, session, request }
    case "PreToolUse": {
      const command = toolInput(payload)!.command
      return request.kind === "command" && typeof command === "string" ? { _tag: "Command", command, request } : null
    }
    default:
      return null
  }
}

/** O4: Claude Code's hooks, in the user's own settings file. */
export const CLAUDE_HOOKS: HookDefinition = {
  minVersion: "2.1.335",
  fact: claudeHookFact,
  ask: claudeHookAsk,
  action: claudeAction,
  reply: hookReply(true),
  plan: (env) => ({
    provider: "claude",
    label: "Claude Code",
    file: join(env.CLAUDE_CONFIG_DIR || join(env.HOME ?? homedir(), ".claude"), "settings.json"),
    onlyKeys: null,
    disabled: (settings) => settings.disableAllHooks === true,
    events: [
      ...[
        "SessionStart",
        "SessionEnd",
        "UserPromptSubmit",
        "PreToolUse",
        "PermissionRequest",
        "PostToolUse",
        "PostToolUseFailure",
        "PostToolBatch",
        "Elicitation",
        "ElicitationResult",
        "Stop",
        "StopFailure",
        "Interrupt",
      ].map((name) => ({
        name,
        // O6: these two can wait for the user.
        timeout: name === "PreToolUse" || name === "PermissionRequest" ? ASKING_HOOK_TIMEOUT_S : 5,
      })),
      { name: "Notification", matcher: "idle_prompt", timeout: 5 },
    ],
    approvals: null,
  }),
}

/**
 * O3: Claude Code in a terminal, with the user's own login. Full access is its
 * `bypassPermissions` mode; the first time, Claude asks the user once in the terminal to
 * accept it, and it asks whether to trust each new folder (C3Code writes nothing into
 * Claude's own settings for it). Ask access is its `manual` mode, named on every start: with
 * no mode, Claude uses the user's default, which can be `auto` and asks nothing (O3 real
 * start, run 1). O5: in that mode only C3Code's own `c3code` command is allowed without
 * asking, for this run alone (the user's choice); Claude's settings are not changed.
 * Auto access is its `auto` mode: a classifier decides instead of the user, and after it has
 * blocked several actions Claude asks the user again. Where auto mode is not available, Claude
 * starts in its manual mode, which asks more, not less.
 */
export const CLAUDE_TERMINAL: TerminalProgram = {
  hooks: CLAUDE_HOOKS,
  args: ({ access, text }) =>
    withTask(
      access === "full"
        ? ["--permission-mode", "bypassPermissions"]
        : [
            "--permission-mode",
            access === "auto" ? "auto" : "manual",
            "--allowedTools",
            "Bash(c3code)",
            "Bash(c3code *)",
          ],
      text,
    ),
  typedLead: "Read the messages from C3Code I paste below and act on them: ",
  extraEnterMs: null,
}
