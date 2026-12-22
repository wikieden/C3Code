/**
 * The MCP tools agents call. Each tool sends one agent command; the agent's identity comes
 * only from its credential, never from a parameter. The server builds the toolkit from these
 * specs with `Tool.Strict`, so unknown parameters are rejected (decoding rule 1).
 */
import * as Schema from "effect/Schema"
import { type AgentCommand, Id, Plan, RequestId, ReviewComments, type Role, TaskId, Text } from "./base.ts"

/**
 * Agents choose the id. In the prototype's R2 both CLIs reused their previous call's id
 * for a different action, because the schema did not say what it is for.
 */
export const REQUEST_ID_DESCRIPTION =
  "A new id that you make up for this action, for example a short random string. Use a different id for every new action, including in later turns. Send the same id again only to retry this exact call, so it is not done twice."
const AgentRequestId = RequestId.annotate({ description: REQUEST_ID_DESCRIPTION })
const Ok = Schema.Struct({ ok: Schema.Boolean })

const spec = <P extends Schema.Struct.Fields, S extends Schema.Top>(
  command: AgentCommand["_tag"],
  description: string,
  parameters: P,
  success: S,
) => ({ command, description, parameters: Schema.Struct({ requestId: AgentRequestId, ...parameters }), success })

export const AgentTools = {
  propose_plan: spec(
    "ProposePlan",
    "Lead: propose a plan. Nothing starts until the user approves it. End your turn after this.",
    { plan: Plan },
    Schema.Struct({ version: Schema.Int }),
  ),
  assign_task: spec(
    "AssignTask",
    "Lead: start a worker for a task in the approved plan. You get a new turn for each question or result, so end your turn instead of checking for updates.",
    { taskId: TaskId },
    Schema.Struct({ agentId: Id }),
  ),
  answer_question: spec(
    "AnswerQuestion",
    "Lead: answer a worker's question if the goal or approved plan already covers it.",
    { questionId: Id, text: Text },
    Ok,
  ),
  ask_user: spec(
    "AskUser",
    "Lead: send a worker's question to the user. You and the worker both get the user's answer.",
    { questionId: Id, text: Text },
    Ok,
  ),
  start_review: spec(
    "StartReview",
    "Lead: start the planned reviewer once every task has a result.",
    {},
    Schema.Struct({ agentId: Id }),
  ),
  ask_lead: spec(
    "AskLead",
    "Worker: ask the lead one question, then end your turn. The answer starts a new turn.",
    { text: Text },
    Schema.Struct({ questionId: Id }),
  ),
  submit_result: spec(
    "SubmitResult",
    "Worker: submit the result of your own task. Submitting does not mean it was verified.",
    { summary: Text },
    Ok,
  ),
  submit_review: spec(
    "SubmitReview",
    "Reviewer: submit your review. It is advice, not verification. Optionally add comments on files, each with a path, a line or null, and the text; the worker whose task covers a file gets them if the task is sent back.",
    { verdict: Schema.Literals(["no-issues", "issues"]), summary: Text, comments: Schema.optionalKey(ReviewComments) },
    Ok,
  ),
  report_progress: spec(
    "ReportProgress",
    "Worker: tell the lead how far you are, in one or two lines. It is only recorded: the lead reads it with its next message, and is not interrupted. Not needed to finish; submit_result does that.",
    { text: Text },
    Ok,
  ),
  request_rework: spec(
    "RequestRework",
    "Lead: send a delivered task back to its worker with what to change, for example after the review. At most 2 reworks for the whole team.",
    { taskId: TaskId, note: Text },
    Ok,
  ),
  propose_resolution: spec(
    "ProposeResolution",
    "Lead: propose how to resolve the merge conflict you were told about. The user decides whether and how it is carried out. The task's worker then follows it as written, so state the one result each conflicting line must have; never leave a choice open. If the user may prefer another result, propose the one you recommend and name the other.",
    { text: Text },
    Ok,
  ),
} as const
export type ToolName = keyof typeof AgentTools

/** The only tools each role has. The MCP list and `decide` both use it. */
export const ROLE_COMMANDS: Readonly<Record<Role, ReadonlyArray<AgentCommand["_tag"]>>> = {
  lead: ["ProposePlan", "AssignTask", "AnswerQuestion", "AskUser", "StartReview", "RequestRework", "ProposeResolution"],
  worker: ["AskLead", "SubmitResult", "ReportProgress"],
  reviewer: ["SubmitReview"],
  solo: [],
}

/** MCP tool names and the command each one sends. */
export const TOOL_COMMANDS: Readonly<Record<string, AgentCommand["_tag"]>> = Object.fromEntries(
  Object.entries(AgentTools).map(([name, tool]) => [name, tool.command]),
)

export const toolsForRole = (role: Role): ReadonlyArray<string> =>
  Object.keys(TOOL_COMMANDS)
    .filter((name) => ROLE_COMMANDS[role].includes(TOOL_COMMANDS[name]!))
    .toSorted()

/** The MCP protocol versions C3Code's server accepts. */
export const SUPPORTED_MCP: ReadonlyArray<string> = ["2025-06-18", "2026-07-28"]
