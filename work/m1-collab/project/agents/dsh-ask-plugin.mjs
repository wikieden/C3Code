/**
 * M4 (option B, the user's choice 2026-12-06): a dsh plugin that makes dsh ask before
 * every action that is not a plain read, so each command and file change reaches C3Code
 * as `session/request_permission` (R1 showed that dsh otherwise asks only when its
 * sandbox blocks something).
 *
 * dsh runs every tool call through the `tools/pre-execute` waterfall
 * (docs/tool-execution-pipeline.md). This listener lets the rest of dsh's policy decide
 * first; a deny or cancel stays as it is. An allow becomes an ask, which dsh's ACP side
 * turns into a permission request carrying the tool call's id; the C3Code bridge already
 * holds that call's title and input from its first update.
 *
 * Loaded by a patch C3Code writes for each run (r0/acpAgents.ts), with an absolute path:
 *
 *   - insert:
 *       - id: c3code-ask
 *         name: '<this file>'
 *
 * Plain JavaScript: dsh loads it with its own Node, without TypeScript.
 */

/** Reads, dsh's own to-do list, and C3Code's tools: these run without asking. */
const NO_ASK = new Set(["read", "read_image", "glob", "grep", "todo_write"])
const C3CODE_TOOL = /^mcp__c3code__/

export const name = "c3code-ask"
export const inject = ["tools"]

/** @param {import("@deepseek-ai/cordis").Context} ctx */
export function apply(ctx) {
  // One line on dsh's stderr, which the bridge keeps the end of: shows the plugin loaded.
  console.error("[c3code-ask] loaded: dsh asks before every action but reads")
  ctx.on(
    "tools/pre-execute",
    async (exec, next) => {
      const downstream = await next()
      if (downstream.kind !== "allow") return downstream
      if (NO_ASK.has(exec.name) || C3CODE_TOOL.test(exec.name)) return downstream
      return { kind: "ask", reason: `C3Code asks before every ${exec.name} call` }
    },
    { prepend: true },
  )
}
