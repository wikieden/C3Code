/**
 * The agents' MCP server at /mcp. Tools are built from the contracts' `AgentTools` with
 * `Tool.Strict`, so a parameter the schema does not list is rejected (decoding rule 1). Who
 * is calling comes only from the Bearer credential of the launch, never from a parameter.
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
import { type AgentCommand, AgentTools, Rejected, ROLE_COMMANDS, TOOL_COMMANDS, type ToolName } from "@c3code/contracts"
import { own } from "@c3code/core"
import { bearer } from "./Security.ts"
import { callAgentTool, type CallingAgent } from "../app/agentCalls.ts"
import { ResultCheck } from "../app/resultCheck.ts"
import { AgentChannel } from "../app/services.ts"
import { TeamStore } from "../app/store/TeamStore.ts"

/** Who is calling. It comes only from the Bearer credential, never from tool arguments. */
export class CurrentAgent extends Context.Service<CurrentAgent, CallingAgent>()("c3code/CurrentAgent") {}

const make = <N extends ToolName>(name: N) => {
  const spec = AgentTools[name]
  return Tool.make(name, {
    description: spec.description,
    parameters: spec.parameters as (typeof AgentTools)[N]["parameters"],
    success: spec.success as (typeof AgentTools)[N]["success"],
    failure: Rejected,
    dependencies: [CurrentAgent],
  }).annotate(Tool.Strict, true)
}

export const AgentToolkit = Toolkit.make(
  make("propose_plan"),
  make("assign_task"),
  make("answer_question"),
  make("ask_user"),
  make("start_review"),
  make("ask_lead"),
  make("submit_result"),
  make("submit_review"),
  make("report_progress"),
  make("request_rework"),
  make("propose_resolution"),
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
    /** Tests only: each call as it was made, so it can be sent again. Kept in memory. */
    readonly onCall?: (call: ToolCall, request: { readonly requestId: string; readonly command: AgentCommand }) => void
  }
>()("c3code/McpConnections") {
  static readonly layer = Layer.sync(McpConnections, () => ({ seen: new Map<string, string>(), calls: [] }))
}

/** One tool call an agent made. Kept in memory, and never what it said. */
export interface ToolCall {
  readonly agentId: string
  readonly launchId: string
  readonly command: AgentCommand["_tag"]
  readonly turnId: string | null
  readonly fingerprint: string
  readonly outcome: "accepted" | "rejected"
  readonly reason: string | null
}

const Handlers = AgentToolkit.toLayer(
  Effect.gen(function* () {
    const store = yield* TeamStore
    const check = yield* ResultCheck
    const connections = yield* McpConnections
    const run = Effect.fnUntraced(function* (tool: ToolName, params: { readonly requestId: string }) {
      const agent = yield* CurrentAgent
      return yield* callAgentTool(store, check, agent, tool, params, "mcp", (record) => {
        const call: ToolCall = {
          agentId: agent.agentId,
          launchId: agent.launchId,
          command: record.command._tag,
          turnId: record.turnId,
          fingerprint: record.fingerprint,
          outcome: record.outcome,
          reason: record.reason,
        }
        connections.calls.push(call)
        connections.onCall?.(call, { requestId: params.requestId, command: record.command })
      })
    })
    // `decide` sets each result's shape, and MCP checks it again against the tool's success schema.
    const handler = (tool: ToolName) => (params: { readonly requestId: string }) => run(tool, params)
    return AgentToolkit.of(
      Object.fromEntries(Object.keys(AgentTools).map((name) => [name, handler(name as ToolName)])) as never,
    )
  }),
)

/** Hides other roles' tools. `decide` still checks the role again in the transaction. */
const RoleTools = McpServer.visibility(
  Effect.gen(function* () {
    const connections = yield* McpConnections
    return ({ method, requestContext, target }: McpServer.MiddlewareOptions) =>
      Effect.map(CurrentAgent, (agent) => {
        const command = own(TOOL_COMMANDS, target)
        // Asked for each tool, also for a role that has none (solo): listing them is what shows it connected.
        if (method === "tools/list") connections.seen.set(agent.launchId, requestContext.protocolVersion)
        const visible = command !== undefined && ROLE_COMMANDS[agent.role].includes(command)
        return visible
      })
  }),
)

const unauthorized = HttpServerResponse.empty({ status: 401 })

/**
 * The launch's credential decides who is calling on every request; the MCP session id
 * does not. Closing the MCP session (DELETE) is also accepted while the launch's process
 * is still ending, so an agent that is being stopped can close cleanly (Codex 401, M1
 * report 10.4). Its credential stops working once the launch has ended.
 */
const AgentAuth = HttpRouter.middleware<{ provides: CurrentAgent }>()(
  Effect.gen(function* () {
    const store = yield* TeamStore
    return Effect.fnUntraced(function* (httpEffect) {
      const request = yield* HttpServerRequest.HttpServerRequest
      const token = bearer(request)
      if (token === null) return unauthorized
      const identity = yield* Effect.orDie(
        request.method === "DELETE" ? store.authenticateClosing(token) : store.authenticate(token),
      )
      if (identity === null) return unauthorized
      const team = yield* Effect.orDie(store.load(identity.teamId))
      const agent = own(team.agents, identity.agentId)
      if (agent === undefined) return unauthorized
      return yield* Effect.provideService(httpEffect, CurrentAgent, { ...identity, role: agent.role, token })
    })
  }),
).layer

export const mcpRoutes = McpServer.layerHttp({
  name: "c3code",
  version: "0.1.1",
  path: "/mcp",
  protocols: [McpProtocol.v2025_06_18, McpProtocol.v2026_07_28],
  // Codex ends its 2025-06-18 session with DELETE as it stops. Without this the answer is
  // 405. AgentAuth has checked the launch's credential first.
  allowSessionTermination: true,
  registrations: McpServer.toolkit(AgentToolkit).pipe(Layer.provide(RoleTools.layer), Layer.provide(Handlers)),
}).pipe(Layer.provide(AgentAuth))

/** The executor's AgentChannel, served by MCP: the version each launch used to list its tools. */
export const agentChannel = Layer.effect(AgentChannel)(
  Effect.gen(function* () {
    const connections = yield* McpConnections
    return { versionOf: (launchId: string) => connections.seen.get(launchId) ?? null }
  }),
)
