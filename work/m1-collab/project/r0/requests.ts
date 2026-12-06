/**
 * How the R1 and R2 runners name an approval request, and when two requests are the same.
 *
 * A request may have no command and no files: dsh's plugin asks before tools such as
 * `working_directory`, which the bridge sends as kind "tool" with the tool's name in
 * `reason` (R2 run 4, M4-R1-REPORT 22). Comparing commands alone made every such request
 * look like a repeat of every other request without a command.
 */
import type { ApprovalRequest } from "../src/contracts.ts"

/** The command, else the files, else the tool's name, else "no detail". */
export const requestDetail = (r: ApprovalRequest): string =>
  r.command ?? ((r.files ?? []).length > 0 ? (r.files ?? []).join(", ") : (r.reason ?? "no detail"))

/** "command (execute): ls", "tool (other): working_directory". */
export const describeRequest = (r: ApprovalRequest): string =>
  `${r.kind}${r.tool === null ? "" : ` (${r.tool})`}: ${requestDetail(r)}`

const filesOf = (r: ApprovalRequest) => JSON.stringify(r.files ?? [])

/**
 * The same action asked for again: same kind and the same command; without a command, the
 * same files; without either, the same tool and reason (for dsh, the tool's name). A
 * command's `reason` is the agent's own free text (Codex, Claude) and can change between
 * asks, so it is not compared when there is a command or files.
 */
export const sameRequest = (a: ApprovalRequest, b: ApprovalRequest): boolean => {
  if (a.kind !== b.kind) return false
  if (a.command !== null || b.command !== null) return a.command === b.command
  if ((a.files ?? []).length > 0 || (b.files ?? []).length > 0) return filesOf(a) === filesOf(b)
  return a.tool === b.tool && a.reason === b.reason
}
