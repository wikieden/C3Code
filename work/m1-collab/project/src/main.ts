/** M1 test server. Local test use only. It listens on 127.0.0.1 and has no option to change that. */
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer"
import * as NodeRuntime from "@effect/platform-node/NodeRuntime"
import * as Effect from "effect/Effect"
import * as HttpRouter from "effect/http/HttpRouter"
import * as Layer from "effect/Layer"
import { randomBytes } from "node:crypto"
import { readFileSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { McpConnections, routes } from "./http.ts"
import * as Supervisor from "./Supervisor.ts"
import * as TeamStore from "./TeamStore.ts"

interface Config {
  readonly port: number
  readonly dbPath: string
  readonly userTokenPath: string
  readonly providers: Supervisor.SupervisorOptions["providers"]
  readonly workRoot: string
  readonly readyTimeoutMs?: number
  readonly crashAt?: string
  /** M3 only. See SupervisorOptions. */
  readonly access?: Supervisor.SupervisorOptions["access"]
  readonly repo?: string
  readonly providerEnv?: Supervisor.SupervisorOptions["providerEnv"]
}

const configPath = process.argv[2]
if (configPath === undefined) throw new Error("usage: main.ts <config.json>")
const config = JSON.parse(readFileSync(configPath, "utf8")) as Config

process.umask(0o077)
const userToken = randomBytes(32).toString("base64url")
// Only this user can read it. It is never logged or put in a URL.
writeFileSync(config.userTokenPath, userToken, { mode: 0o600 })

const supervisor = Supervisor.layer({
  mcpUrl: `http://127.0.0.1:${config.port}/mcp`,
  providers: config.providers,
  workRoot: config.workRoot,
  readyTimeoutMs: config.readyTimeoutMs,
  crashAt: config.crashAt,
  access: config.access,
  repo: config.repo,
  providerEnv: config.providerEnv,
})

const server = HttpRouter.serve(routes({ port: config.port, userToken }), { disableLogger: true }).pipe(
  Layer.provide(supervisor),
  Layer.provide(McpConnections.layer),
  Layer.provide(TeamStore.layerSqlite(config.dbPath)),
  Layer.provide(NodeHttpServer.layer(createServer, { host: "127.0.0.1", port: config.port })),
)

NodeRuntime.runMain(
  Effect.log(`m1 server starting on 127.0.0.1:${config.port}, node ${process.version}`).pipe(
    Effect.andThen(Layer.launch(server)),
  ),
)
