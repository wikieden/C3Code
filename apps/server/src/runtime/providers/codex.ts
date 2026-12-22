/**
 * Codex in the chat runtime: its bridge is agents/codex-bridge.ts, its adapter
 * runtime/chat/realAdapters.ts. Only what Codex really does is declared (ARCHITECTURE-PLAN.md
 * 2.1 rule 4). In the chat runtime Codex's app server waits for C3Code's answer to each
 * request, so the gate is "full". In a terminal, C3Code answers through Codex's hooks (O6), and
 * Codex itself decides what to ask about, so this does not hold there.
 */
import type { ApprovalRequest, Capabilities, HookFact } from "@c3code/contracts"
import { createHash } from "node:crypto"
import { homedir } from "node:os"
import { join } from "node:path"
import type { HookAsk } from "../../app/terminalWatch.ts"
import { ASKING_HOOK_TIMEOUT_S } from "../../infra/hooks/script.ts"
import { approvalRequest } from "../chat/adapterKit.ts"
import {
  elsewhere,
  field,
  type HookDefinition,
  type HookLaunch,
  hookReply,
  inputText,
  realOrSame,
  toolInput,
} from "../terminal/hooks.ts"
import { type TerminalProgram, withTask } from "../terminal/program.ts"

/** Codex asks by item; its `decline` has no field for a note, so the note is the next message. */
export const CODEX_CAPABILITIES: Capabilities = {
  resumesSession: false,
  midTurnMessages: "unused",
  approvalKinds: ["command", "file-change"],
  denyNoteInReply: false,
  gateStrength: "full",
  roles: ["lead", "worker", "reviewer", "solo"],
}

/** The name Codex gives its own built-in MCP server in tool-call items. */
export const CODEX_OWN_SERVER = "codex"

/** Codex's own MCP tools that only list the connected servers' resources. */
export const CODEX_LISTINGS: ReadonlySet<string> = new Set(["list_mcp_resources", "list_mcp_resource_templates"])

/**
 * O4: what one call of Codex's hook means (its hook schemas, 0.174.0). Codex names its turns,
 * so `turn_id` is the prompt. It starts no tool while it waits for a permission, so the next
 * tool shows the question is closed. With full access it asks nothing. In auto mode its own
 * reviewer answers, and the hook runs before that, so there it is no question to the user.
 *
 * Codex runs agents of its own in the same process, with the same environment, so their hooks
 * come here too. Its memory agent (real run 2, 0.174.0) works in ~/.codex/memories, has no
 * agent_id, and may report before the agent's own session does: a call from another folder is
 * not this agent's.
 */
export const codexHookFact = (payload: unknown, launch: HookLaunch): HookFact | null => {
  const session = field(payload, "session_id")
  if (session === null || elsewhere(payload, launch)) return null
  const prompt = field(payload, "turn_id")
  const tool = field(payload, "tool_name")
  const subagent = field(payload, "agent_id") !== null
  switch (field(payload, "hook_event_name")) {
    case "SessionStart": {
      const source = field(payload, "source")
      return subagent ? null : { _tag: "Session", session, switched: source !== "startup" && source !== "compact" }
    }
    case "SessionEnd":
      return subagent ? null : { _tag: "SessionEnd", session }
    case "UserPromptSubmit":
      return subagent ? null : { _tag: "Prompt", session, prompt }
    case "PreToolUse":
      return subagent ? null : { _tag: "ToolStart", session, closes: true }
    case "PermissionRequest":
      return field(payload, "permission_mode") === "bypassPermissions" || launch.access === "auto"
        ? null
        : { _tag: "Ask", session, waitingFor: "permission", tool }
    case "PostToolUse":
      return { _tag: "ToolEnd", session, tool }
    case "Stop":
      return subagent ? null : { _tag: "TurnEnd", session, prompt, outcome: "completed" }
    case "Interrupt":
      return subagent ? null : { _tag: "TurnEnd", session, prompt, outcome: "interrupted" }
    default:
      return null
  }
}

/** The files a patch in Codex's own format changes. */
const patchedFiles = (patch: string) => [
  ...new Set(
    [...patch.matchAll(/^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gm)].map((match) => match[1]!.trim()),
  ),
]

/** O6: the action of a call, as the user sees it. Codex calls every shell command "Bash". */
export const codexAction = (payload: unknown): ApprovalRequest | null => {
  const tool = field(payload, "tool_name")
  const input = toolInput(payload)
  if (tool === null || input === null) return null
  const kind = tool === "Bash" ? "command" : tool === "apply_patch" ? "file-change" : "tool"
  return approvalRequest({
    kind,
    tool,
    command: kind === "command" ? input.command : kind === "tool" ? inputText(input) : null,
    cwd: field(payload, "cwd"),
    reason: input.description,
    files: kind === "file-change" && typeof input.command === "string" ? patchedFiles(input.command) : null,
  })
}

/**
 * O6 (tried on codex-cli 0.174.0): Codex waits for its `PermissionRequest` hook, and shows its
 * own question only when the hook ends without an answer. Its `PreToolUse` can refuse a command,
 * also with full access, but not allow one, so in ask mode Codex can still ask about a guarded
 * command the user has approved; C3Code then answers that with the same approval.
 *
 * In auto mode Codex calls the same hook before its own reviewer, and the reviewer decides only
 * if the hook does not (codex-rs core/src/tools/approvals.rs, 0.174.0). So C3Code leaves the
 * question to the reviewer, except for a guarded command the user has approved already.
 */
export const codexHookAsk = (payload: unknown, launch: HookLaunch): HookAsk | null => {
  const session = field(payload, "session_id")
  const request = codexAction(payload)
  if (request === null || session === null) return null
  switch (field(payload, "hook_event_name")) {
    case "PermissionRequest":
      return field(payload, "permission_mode") === "bypassPermissions" || elsewhere(payload, launch)
        ? null
        : { _tag: "Question", open: false, forUser: launch.access !== "auto", session, request }
    case "PreToolUse": {
      const command = toolInput(payload)!.command
      return request.kind === "command" && typeof command === "string" ? { _tag: "Command", command, request } : null
    }
    default:
      return null
  }
}

const CODEX_EVENTS = [
  { name: "SessionStart", timeout: 5 },
  { name: "SessionEnd", timeout: 3 },
  { name: "UserPromptSubmit", timeout: 5 },
  // O6: these two can wait for the user.
  { name: "PreToolUse", timeout: ASKING_HOOK_TIMEOUT_S },
  { name: "PermissionRequest", timeout: ASKING_HOOK_TIMEOUT_S },
  { name: "PostToolUse", timeout: 5 },
  { name: "Stop", timeout: 5 },
  // Codex allows these two at most 3 seconds.
  { name: "Interrupt", timeout: 3 },
] as const

/** Codex's `event_name` in an approval: `PreToolUse` is `pre_tool_use`. */
const snake = (event: string) => event.replace(/(?!^)([A-Z])/g, "_$1").toLowerCase()

const sorted = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(sorted)
    : typeof value === "object" && value !== null
      ? Object.fromEntries(
          Object.entries(value)
            .toSorted(([a], [b]) => (a < b ? -1 : 1))
            .map(([k, v]) => [k, sorted(v)]),
        )
      : value

/**
 * Codex's own hash of a hook it was told to trust (codex-rs hooks/src/engine/discovery.rs
 * `hook_hash`, config/src/fingerprint.rs; checked against codex-cli 0.174.0): the SHA-256 of
 * the hook as JSON with sorted keys.
 */
export const codexHookHash = (event: string, hook: { readonly command: string; readonly timeout: number }) =>
  `sha256:${createHash("sha256")
    .update(
      JSON.stringify(
        sorted({
          event_name: snake(event),
          hooks: [{ type: "command", command: hook.command, timeout: hook.timeout, async: false }],
        }),
      ),
    )
    .digest("hex")}`

/**
 * O4: Codex's hooks, in the user's own hooks file, and Codex's approval of each in its
 * config.toml, as its own `/hooks` screen would write it when the user trusts them there.
 */
export const CODEX_HOOKS: HookDefinition = {
  minVersion: "0.174.0",
  fact: codexHookFact,
  ask: codexHookAsk,
  action: codexAction,
  reply: hookReply(false),
  plan: (env) => {
    const home = env.CODEX_HOME ? realOrSame(env.CODEX_HOME) : join(env.HOME ?? homedir(), ".codex")
    const file = join(home, "hooks.json")
    return {
      provider: "codex",
      label: "Codex",
      file,
      onlyKeys: ["description", "hooks"],
      disabled: () => false,
      events: CODEX_EVENTS,
      approvals: {
        file: join(home, "config.toml"),
        table: ["hooks", "state"],
        entry: (event, group, handler, hook) => ({
          key: `${file}:${snake(event)}:${group}:${handler}`,
          hash: codexHookHash(event, hook),
        }),
      },
    }
  },
}

/**
 * O3: Codex in a terminal, with the user's own login. Full access is its flag that skips
 * approvals and its sandbox. Ask access names Codex's asking policy and its worktree sandbox
 * on every start, so the user's own Codex settings (for example `approval_policy = "never"`)
 * cannot turn it into no asking. The worker's folder is trusted for this run only (`-c`), as the
 * chat runtime does, so nothing is written to the user's Codex settings and Codex does not
 * ask whether to trust it. O5: its sandbox refuses local connections, so the `c3code` command
 * talks to C3Code through the launch's own folder, the one more folder it may write (the user's
 * choice). Its shell snapshot is off, as in the chat runtime: it writes the login shell's whole
 * environment, the user's keys included, to files in ~/.codex (seen in O8's first real run).
 * Auto access is ask access with Codex's own automatic reviewer in the user's place: the same
 * sandbox, and what it refuses does not run; Codex tells the agent why and does not ask the user.
 */
export const CODEX_TERMINAL: TerminalProgram = {
  hooks: CODEX_HOOKS,
  args: ({ access, cwd, calls, text }) =>
    withTask(
      [
        "-c",
        // The folder as given and as Codex resolves it (on macOS, /var is /private/var).
        `projects={${[...new Set([cwd, realOrSame(cwd)])].map((f) => `${JSON.stringify(f)}={trust_level="trusted"}`).join(",")}}`,
        "-c",
        "features.shell_snapshot=false",
        ...(access === "full"
          ? ["--dangerously-bypass-approvals-and-sandbox"]
          : [
              "--ask-for-approval",
              "on-request",
              "--sandbox",
              "workspace-write",
              "-c",
              // Named in both modes: the user's own Codex settings can choose either.
              `approvals_reviewer="${access === "auto" ? "auto_review" : "user"}"`,
              "--add-dir",
              realOrSame(calls),
            ]),
      ],
      text,
    ),
  typedLead: null,
  extraEnterMs: 1200,
}
