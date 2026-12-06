/** A client of the user's WebSocket RPC, as a non-browser client uses it. */
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as RpcClient from "effect/rpc/RpcClient"
import * as RpcSerialization from "effect/rpc/RpcSerialization"
import * as Socket from "effect/socket/Socket"
import { C3Rpcs } from "@c3code/contracts"

/** Node's WebSocket (undici) accepts handshake headers; the browser's does not. */
const nodeWebSocket = Layer.succeed(Socket.WebSocketConstructor)(
  (url, options) => new globalThis.WebSocket(url, options as never) as never,
)

export const rpcLayer = (url: string, headers: Readonly<Record<string, string>>) =>
  RpcClient.layerProtocolSocket().pipe(
    Layer.provide(Layer.effect(Socket.Socket)(Socket.makeWebSocket(url, { headers }))),
    Layer.provide(nodeWebSocket),
    Layer.provide(RpcSerialization.layerJson),
  )

/** An RPC client for the server at `http://127.0.0.1:<port>`, with the user's session. */
export const rpcClient = Effect.fnUntraced(function* (port: number, token: string) {
  // Built in the caller's scope, so the connection lives as long as the client.
  const context = yield* Layer.build(rpcLayer(`ws://127.0.0.1:${port}/rpc`, { authorization: `Bearer ${token}` }))
  return yield* RpcClient.make(C3Rpcs).pipe(Effect.provide(context))
})
