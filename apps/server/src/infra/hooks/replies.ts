/**
 * O6: what C3Code's hook may tell a CLI, in the form Claude Code and Codex share. Nothing
 * printed means no decision: the CLI goes on as if there were no hook.
 */
const output = (hookSpecificOutput: Readonly<Record<string, unknown>>) => JSON.stringify({ hookSpecificOutput })

/** The answer to the CLI's permission question. */
export const permissionReply = (approve: boolean, message: string) =>
  output({
    hookEventName: "PermissionRequest",
    decision: approve ? { behavior: "allow" } : { behavior: "deny", message },
  })

/** Before a command runs: run it (not every CLI takes this), or do not. */
export const commandReply = (decision: "allow" | "deny", reason: string) =>
  output({ hookEventName: "PreToolUse", permissionDecision: decision, permissionDecisionReason: reason })
