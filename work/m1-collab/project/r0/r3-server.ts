/**
 * C3Code's server for R3, in its own process, so R3 can kill it with SIGKILL and start
 * it again on the same database (plan 4.4), as the M1 simulation does with src/main.ts.
 *
 * It gets its settings, including the user's credential, from the R3 process over the
 * private IPC channel, never from a file, an argument or the environment. Over the same
 * channel it reports each launch's credential and each tool call, which R3 needs to
 * check old credentials and to send a call again. Nothing of this is written anywhere.
 */
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer"
import * as NodeRuntime from "@effect/platform-node/NodeRuntime"
import * as HttpRouter from "effect/http/HttpRouter"
import * as Layer from "effect/Layer"
import { createServer } from "node:http"
import { McpConnections, routes, type ToolCall } from "../src/http.ts"
import * as Supervisor from "../src/Supervisor.ts"
import * as TeamStore from "../src/TeamStore.ts"

export interface R3ServerConfig {
  readonly port: number
  readonly dbPath: string
  readonly userToken: string
  readonly providers: Supervisor.SupervisorOptions["providers"]
  readonly workRoot: string
  readonly readyTimeoutMs: number
  readonly baseEnv: Readonly<Record<string, string>>
}

export type R3ServerMessage =
  | { readonly type: "launch"; readonly agentId: string; readonly launchId: string; readonly token: string }
  | {
      readonly type: "call"
      readonly call: ToolCall
      readonly requestId: string
      readonly args: Readonly<Record<string, unknown>>
    }

const send = (message: R3ServerMessage) => {
  if (process.connected) process.send?.(message)
}

if (process.send === undefined) {
  process.stderr.write("r3-server runs only as R3's child process\n")
  process.exit(2)
}

// R3 is gone: stop as a server normally does, which stops every agent.
process.on("disconnect", () => process.kill(process.pid, "SIGTERM"))

process.once("message", (value) => {
  const config = value as R3ServerConfig
  const connections = {
    seen: new Map<string, string>(),
    calls: new Array<ToolCall>(),
    onCall: (call: ToolCall, request: { readonly requestId: string; readonly command: { readonly _tag: string } }) => {
      const { _tag, ...args } = request.command
      send({ type: "call", call, requestId: request.requestId, args })
    },
  }
  const supervisor = Supervisor.layer({
    mcpUrl: `http://127.0.0.1:${config.port}/mcp`,
    providers: config.providers,
    secrets: {},
    onLaunch: (launch) =>
      send({ type: "launch", agentId: launch.agentId, launchId: launch.launchId, token: launch.token }),
    workRoot: config.workRoot,
    readyTimeoutMs: config.readyTimeoutMs,
    baseEnv: config.baseEnv,
  })
  const server = HttpRouter.serve(routes({ port: config.port, userToken: config.userToken }), {
    disableLogger: true,
  }).pipe(
    Layer.provide(supervisor),
    Layer.provide(Layer.succeed(McpConnections, connections)),
    Layer.provide(TeamStore.layerSqlite(config.dbPath)),
    Layer.provide(NodeHttpServer.layer(createServer, { host: "127.0.0.1", port: config.port })),
  )
  // SIGTERM ends the server normally, so the Supervisor stops its agents. SIGKILL cannot be caught.
  NodeRuntime.runMain(Layer.launch(server))
})
