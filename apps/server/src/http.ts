/**
 * HTTP only: agents use /mcp and the user uses /user. They have separate
 * credentials, and both call the same TeamStore. Every request must come
 * through loopback with the right Host, and must not come from a web page.
 */
import * as McpProtocol from "effect/ai/McpProtocol"
import * as McpServer from "effect/ai/McpServer"
import * as Tool from "effect/ai/Tool"
import * as Toolkit from "effect/ai/Toolkit"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as HttpRouter from "effect/http/HttpRouter"
import * as HttpServerRequest from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"
import { createHash, timingSafeEqual } from "node:crypto"
import {
  type AgentCommand,
  Id,
  Plan,
  Rejected,
  RequestId,
  type Role,
  StrictParse,
  TaskId,
  Text,
} from "@c3code/contracts"
import { UserRequest } from "@c3code/contracts"
import { own, ROLE_COMMANDS, TOOL_COMMANDS } from "./domain.ts"
import { type AgentIdentity, TeamStore } from "./TeamStore.ts"

/** Who is calling. It comes only from the Bearer token, never from tool arguments. */
export class CurrentAgent extends Context.Service<
  CurrentAgent,
  AgentIdentity & { readonly role: Role; readonly token: string }
>()("m1/CurrentAgent") {}

const Ok = Schema.Struct({ ok: Schema.Boolean })
/**
 * Agents choose the id. In R2 pairing A run 1 both CLIs reused their previous call's id
 * for a different action, because the schema did not say what it is for.
 */
export const REQUEST_ID_DESCRIPTION =
  "A new id that you make up for this action, for example a short random string. Use a different id for every new action, including in later turns. Send the same id again only to retry this exact call, so it is not done twice."
const AgentRequestId = RequestId.annotate({ description: REQUEST_ID_DESCRIPTION })
const shared = { failure: Rejected, dependencies: [CurrentAgent] }

const tools = [
  Tool.make("propose_plan", {
    ...shared,
    description: "Lead: propose a plan. Nothing starts until the user approves it. End your turn after this.",
    parameters: Schema.Struct({ requestId: AgentRequestId, plan: Plan }),
    success: Schema.Struct({ version: Schema.Int }),
  }).annotate(Tool.Strict, true),
  Tool.make("assign_task", {
    ...shared,
    description:
      "Lead: start a worker for a task in the approved plan. You get a new turn for each question or result, so end your turn instead of checking for updates.",
    parameters: Schema.Struct({ requestId: AgentRequestId, taskId: TaskId }),
    success: Schema.Struct({ agentId: Id }),
  }).annotate(Tool.Strict, true),
  Tool.make("answer_question", {
    ...shared,
    description: "Lead: answer a worker's question if the goal or approved plan already covers it.",
    parameters: Schema.Struct({ requestId: AgentRequestId, questionId: Id, text: Text }),
    success: Ok,
  }).annotate(Tool.Strict, true),
  Tool.make("ask_user", {
    ...shared,
    description: "Lead: send a worker's question to the user. You and the worker both get the user's answer.",
    parameters: Schema.Struct({ requestId: AgentRequestId, questionId: Id, text: Text }),
    success: Ok,
  }).annotate(Tool.Strict, true),
  Tool.make("start_review", {
    ...shared,
    description: "Lead: start the planned reviewer once every task has a result.",
    parameters: Schema.Struct({ requestId: AgentRequestId }),
    success: Schema.Struct({ agentId: Id }),
  }).annotate(Tool.Strict, true),
  Tool.make("ask_lead", {
    ...shared,
    description: "Worker: ask the lead one question, then end your turn. The answer starts a new turn.",
    parameters: Schema.Struct({ requestId: AgentRequestId, text: Text }),
    success: Schema.Struct({ questionId: Id }),
  }).annotate(Tool.Strict, true),
  Tool.make("submit_result", {
    ...shared,
    description: "Worker: submit the result of your own task. Submitting does not mean it was verified.",
    parameters: Schema.Struct({ requestId: AgentRequestId, summary: Text }),
    success: Ok,
  }).annotate(Tool.Strict, true),
  Tool.make("submit_review", {
    ...shared,
    description: "Reviewer: submit your review. It is advice, not verification.",
    parameters: Schema.Struct({
      requestId: AgentRequestId,
      verdict: Schema.Literals(["no-issues", "issues"]),
      summary: Text,
    }),
    success: Ok,
  }).annotate(Tool.Strict, true),
] as const

const AgentToolkit = Toolkit.make(...tools)

/** `decide` sets each result's shape, and MCP checks it again against the tool's success schema. */
const as =
  <A>() =>
  (value: unknown) =>
    value as A
const version = as<{ readonly version: number }>()
const agentId = as<{ readonly agentId: string }>()
const questionId = as<{ readonly questionId: string }>()
const ok = as<{ readonly ok: boolean }>()

const Handlers = AgentToolkit.toLayer(
  Effect.gen(function* () {
    const store = yield* TeamStore
    const connections = yield* McpConnections
    const run = Effect.fnUntraced(function* (requestId: string, command: AgentCommand) {
      const agent = yield* CurrentAgent
      // The turn the agent was in when it called, for the R2 checks. Null between turns.
      const turnId = own((yield* Effect.orDie(store.load(agent.teamId))).agents, agent.agentId)?.turn?.id ?? null
      const record = (outcome: ToolCall["outcome"], reason: string | null) => {
        const call: ToolCall = {
          agentId: agent.agentId,
          launchId: agent.launchId,
          command: command._tag,
          turnId,
          // Tells repeated calls apart without keeping what they said.
          fingerprint: createHash("sha256").update(JSON.stringify(command)).digest("hex").slice(0, 16),
          outcome,
          reason,
        }
        connections.calls.push(call)
        connections.onCall?.(call, { requestId, command })
      }
      // Messages are saved and sent to other agents, so they must never contain a token.
      if (JSON.stringify([requestId, command]).includes(agent.token)) {
        record("rejected", "contains the credential")
        return yield* new Rejected({ reason: "a message must not contain your credential" })
      }
      const actor = { _tag: "Agent", agentId: agent.agentId, launchId: agent.launchId } as const
      // Only a rule's rejection is shown to the agent. Storage errors are internal.
      return yield* store.execute(agent.teamId, actor, requestId, command).pipe(
        Effect.catchTags({ SqlError: Effect.die, SchemaError: Effect.die }),
        Effect.tap(() => Effect.sync(() => record("accepted", null))),
        // A rejection's reason is one of the rules' fixed texts, never the agent's words.
        Effect.tapError((error) => Effect.sync(() => record("rejected", error.reason))),
      )
    })
    return AgentToolkit.of({
      propose_plan: (p) => Effect.map(run(p.requestId, { _tag: "ProposePlan", plan: p.plan }), version),
      assign_task: (p) => Effect.map(run(p.requestId, { _tag: "AssignTask", taskId: p.taskId }), agentId),
      answer_question: (p) =>
        Effect.map(run(p.requestId, { _tag: "AnswerQuestion", questionId: p.questionId, text: p.text }), ok),
      ask_user: (p) => Effect.map(run(p.requestId, { _tag: "AskUser", questionId: p.questionId, text: p.text }), ok),
      start_review: (p) => Effect.map(run(p.requestId, { _tag: "StartReview" }), agentId),
      ask_lead: (p) => Effect.map(run(p.requestId, { _tag: "AskLead", text: p.text }), questionId),
      submit_result: (p) => Effect.map(run(p.requestId, { _tag: "SubmitResult", summary: p.summary }), ok),
      submit_review: (p) =>
        Effect.map(run(p.requestId, { _tag: "SubmitReview", verdict: p.verdict, summary: p.summary }), ok),
    })
  }),
)

/**
 * Which MCP version each launch was using when this server listed its tools. A
 * successful HTTP status is not enough, because it can still carry an MCP error.
 * Kept in memory: a restart ends every launch.
 */
export class McpConnections extends Context.Service<
  McpConnections,
  {
    readonly seen: Map<string, string>
    readonly calls: Array<ToolCall>
    /** R3 only: each call as it was made, so the test can send it again. Kept in memory. */
    readonly onCall?: (call: ToolCall, request: { readonly requestId: string; readonly command: AgentCommand }) => void
  }
>()("m1/McpConnections") {
  static readonly layer = Layer.sync(McpConnections, () => ({ seen: new Map<string, string>(), calls: [] }))
}

/** One tool call an agent made, for the R2 checks. Kept in memory, and never what it said. */
export interface ToolCall {
  readonly agentId: string
  readonly launchId: string
  readonly command: AgentCommand["_tag"]
  readonly turnId: string | null
  readonly fingerprint: string
  readonly outcome: "accepted" | "rejected"
  readonly reason: string | null
}

/** Hides other roles' tools. `decide` still checks the role again in the transaction. */
const RoleTools = McpServer.visibility(
  Effect.gen(function* () {
    const connections = yield* McpConnections
    return ({ method, requestContext, target }: McpServer.MiddlewareOptions) =>
      Effect.map(CurrentAgent, (agent) => {
        const command = own(TOOL_COMMANDS, target)
        const visible = command !== undefined && ROLE_COMMANDS[agent.role].includes(command)
        if (visible && method === "tools/list") {
          connections.seen.set(agent.launchId, requestContext.protocolVersion)
        }
        return visible
      })
  }),
)

const bearer = (request: HttpServerRequest.HttpServerRequest): string | null =>
  /^Bearer ([A-Za-z0-9_-]{20,})$/.exec(request.headers.authorization ?? "")?.[1] ?? null

const unauthorized = HttpServerResponse.empty({ status: 401 })

const AgentAuth = HttpRouter.middleware<{ provides: CurrentAgent }>()(
  Effect.gen(function* () {
    const store = yield* TeamStore
    return Effect.fnUntraced(function* (httpEffect) {
      const token = bearer(yield* HttpServerRequest.HttpServerRequest)
      if (token === null) return unauthorized
      // The token decides who is calling on every request. The MCP session id does not.
      const identity = yield* Effect.orDie(store.authenticate(token))
      if (identity === null) return unauthorized
      const team = yield* Effect.orDie(store.load(identity.teamId))
      const agent = own(team.agents, identity.agentId)
      if (agent === undefined) return unauthorized
      return yield* Effect.provideService(httpEffect, CurrentAgent, {
        ...identity,
        role: agent.role,
        token,
      })
    })
  }),
).layer

const digest = (text: string) => createHash("sha256").update(text).digest()

/** Re-checks an agent's processes. The server supplies the result, never the caller. */
export class Recheck extends Context.Service<
  Recheck,
  { readonly agent: (teamId: string, agentId: string) => Effect.Effect<unknown, Rejected> }
>()("m1/Recheck") {}

const userRoutes = (userToken: string) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const store = yield* TeamStore
      const recheck = yield* Recheck
      const expected = digest(userToken)
      const isUser = Effect.map(HttpServerRequest.HttpServerRequest, (request) => {
        const token = bearer(request)
        return token !== null && timingSafeEqual(digest(token), expected)
      })
      const command = Effect.gen(function* () {
        if (!(yield* isUser)) return unauthorized
        const body = yield* HttpServerRequest.schemaBodyJson(UserRequest, StrictParse)
        const result =
          body.command._tag === "RecheckAgent"
            ? yield* recheck.agent(body.teamId, body.command.agentId)
            : yield* store.execute(body.teamId, { _tag: "User" }, body.requestId, body.command)
        return HttpServerResponse.jsonUnsafe({ result })
      }).pipe(
        Effect.catchTags({
          Rejected: (error) =>
            Effect.succeed(HttpServerResponse.jsonUnsafe({ rejected: error.reason }, { status: 409 })),
          SchemaError: () => Effect.succeed(HttpServerResponse.empty({ status: 400 })),
          HttpServerError: () => Effect.succeed(HttpServerResponse.empty({ status: 400 })),
          SqlError: Effect.die,
        }),
      )
      const read = Effect.gen(function* () {
        if (!(yield* isUser)) return unauthorized
        const { teamId = "" } = yield* HttpRouter.params
        return HttpServerResponse.jsonUnsafe({ team: yield* store.load(teamId), events: yield* store.events(teamId) })
      }).pipe(Effect.orDie)
      return Layer.mergeAll(
        HttpRouter.add("POST", "/user/command", command),
        HttpRouter.add("GET", "/user/teams/:teamId", read),
      )
    }),
  )

/** Blocks web pages (Origin) and DNS rebinding (Host) before checking credentials. */
const localOnly = (port: number) =>
  HttpRouter.middleware(
    (httpEffect) =>
      Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) => {
        const { host, origin } = request.headers
        const local = (host === `127.0.0.1:${port}` || host === `localhost:${port}`) && origin === undefined
        return local ? httpEffect : Effect.succeed(HttpServerResponse.empty({ status: 403 }))
      }),
    { global: true },
  )

export const routes = (options: { readonly port: number; readonly userToken: string }) =>
  Layer.mergeAll(
    McpServer.layerHttp({
      name: "c3code-m1",
      version: "0.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2025_06_18, McpProtocol.v2026_07_28],
      registrations: McpServer.toolkit(AgentToolkit).pipe(Layer.provide(RoleTools.layer), Layer.provide(Handlers)),
    }).pipe(Layer.provide(AgentAuth)),
    userRoutes(options.userToken),
    localOnly(options.port),
  )
