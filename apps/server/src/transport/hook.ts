/**
 * O4: POST /hook, where the hook of a CLI in a C3Code terminal reports (infra/hooks/script.ts).
 * The caller is a launch's hook token; what it may say is only about that launch. What it is
 * told is nothing, or the user's own decision (O6): it can ask for one, never make one.
 *
 *   200  print this: the answer to a permission question, or that a guarded command may not run
 *   202  the user is being asked; ask again for the answer, and print this if none comes
 *   204  taken (also when it changes nothing), or left to the CLI
 *   400  not a call of the hook; not worth keeping
 *   401  no running launch has this token; the hook keeps the call for the next server
 *   410  there is no such question
 *   413  larger than a call can be
 */
import * as Effect from "effect/Effect"
import * as ByteSize from "effect/ByteSize"
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage"
import * as HttpRouter from "effect/http/HttpRouter"
import * as HttpServerRequest from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import { type HookOutcome, TerminalWatch } from "../app/terminalWatch.ts"
import { HOOK_ANSWER_HEADER, HOOK_ID_HEADER, HOOK_PATH, HOOK_PROVIDER_HEADER } from "../infra/hooks/script.ts"
import { bearer } from "./Security.ts"

/** A call holds what a tool was given and returned, which can be long. */
const MAX_CALL = 8 * 1024 * 1024

const status = (code: number) => HttpServerResponse.empty({ status: code })

const respond = (outcome: HookOutcome, unreadable: number) => {
  switch (outcome._tag) {
    case "Reply":
      return HttpServerResponse.text(outcome.text, { status: 200 })
    case "Wait":
      return HttpServerResponse.text(outcome.otherwise, { status: 202 })
    case "Taken":
      return status(204)
    case "Unreadable":
      return status(unreadable)
    case "Unknown":
      return status(401)
  }
}

export const hookRoutes = HttpRouter.add(
  "POST",
  HOOK_PATH,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    const watch = yield* TerminalWatch
    const token = bearer(request)
    if (token === null) return status(401)
    const id = request.headers[HOOK_ID_HEADER] ?? ""
    const provider = request.headers[HOOK_PROVIDER_HEADER] ?? ""
    if (!/^[0-9-]{1,40}$/.test(id) || !/^[a-z-]{1,40}$/.test(provider)) return status(400)
    if (request.headers[HOOK_ANSWER_HEADER] === "wait")
      return respond(yield* watch.answer(token, { id, provider }), 410)
    if (Number(request.headers["content-length"] ?? 0) > MAX_CALL) return status(413)
    const body = yield* request.text.pipe(
      Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.fromInputUnsafe(MAX_CALL)),
      Effect.orElseSucceed(() => null),
    )
    if (body === null) return status(413)
    const canWait = request.headers[HOOK_ANSWER_HEADER] === "can"
    return respond(yield* watch.hook(token, { id, provider, body, at: new Date().toISOString(), canWait }), 400)
  }),
)
