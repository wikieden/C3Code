/**
 * Transport layer only: Effect RPC over WebSocket at /rpc and MCP (Streamable
 * HTTP) at /mcp. Both call the same NoteStore service methods.
 */
import { M0Rpcs, M0Toolkit } from "@m0/contracts"
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer"
import * as McpProtocol from "effect/ai/McpProtocol"
import * as McpServer from "effect/ai/McpServer"
import * as Effect from "effect/Effect"
import * as HttpRouter from "effect/http/HttpRouter"
import * as Layer from "effect/Layer"
import * as RpcSerialization from "effect/rpc/RpcSerialization"
import * as RpcServer from "effect/rpc/RpcServer"
import * as Stream from "effect/Stream"
import { createServer } from "node:http"
import * as NodeSqlite from "node:sqlite"
import * as NoteStore from "./NoteStore.ts"

export interface ServerOptions {
  readonly host: string
  readonly port: number
  readonly dbPath: string
  readonly maxNotes?: number | undefined
  /** Extra origins allowed to call MCP from a browser. */
  readonly allowedOrigins?: ReadonlyArray<string> | undefined
}

const sqliteVersion = (() => {
  const db = new NodeSqlite.DatabaseSync(":memory:")
  try {
    const row = db.prepare("SELECT sqlite_version() AS v").get() as { v: string }
    return row.v
  } finally {
    db.close()
  }
})()

const RpcHandlers = M0Rpcs.toLayer(
  Effect.gen(function* () {
    const store = yield* NoteStore.NoteStore
    return M0Rpcs.of({
      AddNote: (command) => store.submit(command).pipe(Effect.catchTag("SqlError", Effect.die)),
      WatchNotes: ({ afterSeq }) => store.watch(afterSeq).pipe(Stream.orDie),
      ServerInfo: () => Effect.succeed({ node: process.version, sqlite: sqliteVersion, pid: process.pid }),
    })
  }),
)

const ToolHandlers = M0Toolkit.toLayer(
  Effect.gen(function* () {
    const store = yield* NoteStore.NoteStore
    let counter = 0
    return M0Toolkit.of({
      list_notes: ({ limit }) => store.recent(limit).pipe(Effect.orDie),
      add_note: ({ text }) =>
        store
          .submit({
            commandId: `mcp-${process.pid}-${Date.now()}-${++counter}`,
            text,
            origin: { source: "mcp", client: "mcp" },
          })
          .pipe(Effect.catchTag("SqlError", Effect.die)),
    })
  }),
)

export const makeLayer = (options: ServerOptions) => {
  const rpc = RpcServer.layerHttp({ group: M0Rpcs, path: "/rpc", protocol: "websocket" }).pipe(
    Layer.provide(RpcHandlers),
    Layer.provide(RpcSerialization.layerJson),
  )
  const mcp = McpServer.layerHttp({
    name: "m0-spike",
    version: "0.0.0",
    path: "/mcp",
    protocols: [McpProtocol.v2025_06_18],
    allowedOrigins: options.allowedOrigins ?? [],
    registrations: McpServer.toolkit(M0Toolkit).pipe(Layer.provide(ToolHandlers)),
  })
  return HttpRouter.serve(Layer.mergeAll(rpc, mcp)).pipe(
    Layer.provide(NoteStore.layer({ maxNotes: options.maxNotes ?? 10_000 })),
    Layer.provide(NoteStore.layerSqlite(options.dbPath)),
    Layer.provide(NodeHttpServer.layer(createServer, { host: options.host, port: options.port })),
  )
}
