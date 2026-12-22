/**
 * O5: the server's side of the `c3code` command (infra/calls). It reads each launch's
 * requests from its folder, runs them with the same rules as the MCP tools (app/agentCalls.ts),
 * and writes the answer back. Who is calling comes only from the launch's credential in the
 * request, and it must be the launch whose folder holds it.
 *
 * A request is answered, then deleted. If the server stops in between, the next one runs it
 * again with the same request id, and the store gives the first result again.
 */
import * as Cause from "effect/Cause"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"
import { AgentTools, StrictParse, type ToolName, toolsForRole } from "@c3code/contracts"
import { own } from "@c3code/core"
import { callAgentTool, checkText } from "../app/agentCalls.ts"
import { ResultCheck } from "../app/resultCheck.ts"
import { TeamStore } from "../app/store/TeamStore.ts"
import type { CallFiles, CallRequest } from "../infra/calls/files.ts"

/** How often the folders are read. */
export const CALLS_EVERY_MS = 150

/**
 * Each command, the tool it calls, and what comes after its name, in order (O5-3: every
 * role's tools). "json" is a JSON object: the parameter itself, or, for "fields", the tool's
 * parameters. Only the last argument may be "-", which the script reads from standard input.
 */
interface Op {
  readonly tool: ToolName
  readonly args: ReadonlyArray<{ readonly field: string; readonly kind: "text" | "json" | "fields" }>
  readonly usage: string
}
const textArg = (field: string) => ({ field, kind: "text" as const })
const OPS: Readonly<Record<string, Op | "check">> = {
  check: "check",
  ask: { tool: "ask_lead", args: [textArg("text")], usage: 'c3code ask "<question>"' },
  submit: { tool: "submit_result", args: [textArg("summary")], usage: 'c3code submit "<summary>"' },
  progress: { tool: "report_progress", args: [textArg("text")], usage: 'c3code progress "<note>"' },
  plan: { tool: "propose_plan", args: [{ field: "plan", kind: "json" }], usage: "c3code plan '<plan as JSON>'" },
  assign: { tool: "assign_task", args: [textArg("taskId")], usage: "c3code assign <task id>" },
  answer: {
    tool: "answer_question",
    args: [textArg("questionId"), textArg("text")],
    usage: 'c3code answer <question id> "<answer>"',
  },
  "ask-user": {
    tool: "ask_user",
    args: [textArg("questionId"), textArg("text")],
    usage: 'c3code ask-user <question id> "<question>"',
  },
  "start-review": { tool: "start_review", args: [], usage: "c3code start-review" },
  rework: {
    tool: "request_rework",
    args: [textArg("taskId"), textArg("note")],
    usage: 'c3code rework <task id> "<what to change>"',
  },
  resolve: { tool: "propose_resolution", args: [textArg("text")], usage: 'c3code resolve "<how to resolve it>"' },
  "submit-review": {
    tool: "submit_review",
    args: [{ field: "", kind: "fields" }],
    usage: "c3code submit-review '<review as JSON>'",
  },
}

/** What the command prints after a request was taken: what to do next. */
const field = (result: unknown, name: string) => String((result as Record<string, unknown> | null)?.[name])
const DONE: Partial<Record<ToolName, (result: unknown) => string>> = {
  ask_lead: (result) =>
    `Your question (${field(result, "questionId")}) was sent to the lead. End your turn now; the answer comes as a new message.`,
  submit_result: () => "Your result was submitted. End your turn now.",
  report_progress: () => "Your note was recorded for the lead. Go on with your task.",
  propose_plan: (result) =>
    `Plan version ${field(result, "version")} was proposed. Nothing starts until the user approves it. End your turn now.`,
  assign_task: (result) =>
    `The task was given to ${field(result, "agentId")}. Each of its questions and its result comes as a new message, so end your turn when nothing else is left to do.`,
  answer_question: () => "Your answer was sent to the worker.",
  ask_user: () => "The question was sent to the user. You and the worker both get the answer as a new message.",
  start_review: (result) =>
    `The review started (${field(result, "agentId")}). End your turn; the review comes as a new message.`,
  request_rework: () => "The task was sent back to its worker. Its new result comes as a new message.",
  propose_resolution: () => "Your proposal was sent to the user, who decides. End your turn now.",
  submit_review: () => "Your review was submitted. End your turn now.",
}

/** The decode error, cut short: the agent needs it to correct its JSON. */
const schemaProblem = (error: unknown) => String((error as { message?: unknown })?.message ?? error).slice(0, 1500)

const ok = (text: string) => `ok\n${text}\n`
const refused = (reason: string) => `refused\nC3Code refused this: ${reason}.\n`
const usage = (text: string) => `usage\nc3code: ${text} Run: c3code guide\n`

export const commandCalls = (files: CallFiles) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const store = yield* TeamStore
      const check = yield* ResultCheck

      const handle = Effect.fnUntraced(function* (launchId: string, request: CallRequest) {
        const identity = yield* Effect.orDie(store.authenticate(request.token))
        if (identity === null || identity.launchId !== launchId) {
          return refused("this launch is not running, so its requests are not taken")
        }
        const team = yield* Effect.orDie(store.load(identity.teamId))
        const agent = own(team.agents, identity.agentId)
        if (agent === undefined) return refused("this agent is not in the team")
        const op = own(OPS, request.op)
        if (op === undefined || (op !== "check" && !toolsForRole(agent.role).includes(op.tool))) {
          return usage(`there is no command "${request.op}" for you.`)
        }
        if (op === "check") {
          if (request.args.length > 0) return usage("check takes nothing after it.")
          // Marks what it shows as read, so C3Code does not point to it again (O5-2).
          const fresh = yield* store
            .execute(identity.teamId, { _tag: "System" }, `c3code-check-${request.id}`, {
              _tag: "CheckMail",
              agentId: agent.id,
              launchId,
            })
            .pipe(
              Effect.map((result) => result as ReadonlyArray<{ readonly kind: unknown; readonly body: unknown }>),
              Effect.catchTag("Rejected", () => Effect.succeed(null)),
              Effect.catchTags({ SqlError: Effect.die, SchemaError: Effect.die }),
            )
          if (fresh === null) return refused("this launch is not running, so its requests are not taken")
          return ok(checkText(yield* Effect.orDie(store.load(identity.teamId)), agent.id, fresh))
        }
        if (request.args.length !== op.args.length) return usage(`use it like this: ${op.usage}.`)
        let params: Record<string, unknown> = { requestId: `c3code-${request.id}` }
        for (const [i, arg] of op.args.entries()) {
          const given = request.args[i]!
          if (arg.kind === "text") {
            params[arg.field] = given
            continue
          }
          let parsed: unknown
          try {
            parsed = JSON.parse(given)
          } catch {
            return usage(`what comes after ${request.op} must be JSON. Use it like this: ${op.usage}.`)
          }
          if (arg.kind === "json") params[arg.field] = parsed
          else if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed))
            params = { ...(parsed as Record<string, unknown>), ...params }
          else return usage(`what comes after ${request.op} must be a JSON object.`)
        }
        const decoded = yield* Schema.decodeUnknownEffect(
          AgentTools[op.tool].parameters,
          StrictParse,
        )(params).pipe(Effect.result)
        if (decoded._tag === "Failure") {
          return refused(
            op.args.every((a) => a.kind === "text")
              ? "each text must be 1 to 4000 characters, and ids as C3Code gave them"
              : `it does not match what C3Code expects: ${schemaProblem(decoded.failure)}`,
          )
        }
        const calling = { ...identity, role: agent.role, token: request.token }
        return yield* callAgentTool(store, check, calling, op.tool, decoded.success, "command").pipe(
          Effect.map((result) => ok(DONE[op.tool]?.(result) ?? "Done.")),
          Effect.catchTag("Rejected", (error) => Effect.succeed(refused(error.reason))),
        )
      })

      const tick = Effect.gen(function* () {
        for (const launchId of files.launches()) {
          for (const request of files.requests(launchId)) {
            const answer =
              "bad" in request ? refused("C3Code could not read this request") : yield* handle(launchId, request)
            files.answer(launchId, request.id, answer)
          }
        }
      })

      yield* Effect.sleep(CALLS_EVERY_MS).pipe(
        Effect.andThen(tick),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.failCause(cause)
            : Effect.logError("could not answer a c3code request", cause),
        ),
        Effect.forever,
        Effect.forkScoped,
      )
    }),
  )
