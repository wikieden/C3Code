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
import { TeamStore } from "../app/store/TeamStore.ts"
import type { CallFiles, CallRequest } from "../infra/calls/files.ts"

/** How often the folders are read. */
export const CALLS_EVERY_MS = 150

/** Each command, and the tool it calls with its text as which parameter. */
const OPS: Readonly<Record<string, { readonly tool: ToolName; readonly field: string } | "check">> = {
  check: "check",
  ask: { tool: "ask_lead", field: "text" },
  submit: { tool: "submit_result", field: "summary" },
  progress: { tool: "report_progress", field: "text" },
}

/** What the command prints after a request was taken: what to do next. */
const DONE: Partial<Record<ToolName, (result: unknown) => string>> = {
  ask_lead: (result) =>
    `Your question (${String((result as { readonly questionId?: unknown }).questionId)}) was sent to the lead. End your turn now; the answer comes as a new message.`,
  submit_result: () => "Your result was submitted. End your turn now.",
  report_progress: () => "Your note was recorded for the lead. Go on with your task.",
}

const ok = (text: string) => `ok\n${text}\n`
const refused = (reason: string) => `refused\nC3Code refused this: ${reason}.\n`

export const commandCalls = (files: CallFiles) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const store = yield* TeamStore

      const handle = Effect.fnUntraced(function* (launchId: string, request: CallRequest) {
        const identity = yield* Effect.orDie(store.authenticate(request.token))
        if (identity === null || identity.launchId !== launchId) {
          return refused("this launch is not running, so its requests are not taken")
        }
        const team = yield* Effect.orDie(store.load(identity.teamId))
        const agent = own(team.agents, identity.agentId)
        if (agent === undefined) return refused("this agent is not in the team")
        const op = own(OPS, request.op)
        if (op === undefined) return refused("there is no such command; run: c3code guide")
        if (op === "check") {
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
        if (!toolsForRole(agent.role).includes(op.tool)) return refused("this command is not one of your role's")
        const params = { requestId: `c3code-${request.id}`, [op.field]: request.text ?? "" }
        const decoded = yield* Schema.decodeUnknownEffect(
          AgentTools[op.tool].parameters,
          StrictParse,
        )(params).pipe(Effect.option)
        if (decoded._tag === "None") return refused("the text must be 1 to 4000 characters")
        const calling = { ...identity, role: agent.role, token: request.token }
        return yield* callAgentTool(store, calling, op.tool, decoded.value, "command").pipe(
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
