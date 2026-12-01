import { M0Rpcs, type Note, resumeNotes } from "@m0/contracts"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as AtomRpc from "effect/reactivity/AtomRpc"
import * as RpcClient from "effect/rpc/RpcClient"
import * as RpcSerialization from "effect/rpc/RpcSerialization"
import * as Socket from "effect/socket/Socket"
import * as Stream from "effect/Stream"

const socketUrl = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/rpc`

export class M0Client extends AtomRpc.Service<M0Client>()("M0Client", {
  group: M0Rpcs,
  protocol: RpcClient.layerProtocolSocket({ retryTransientErrors: true }).pipe(
    Layer.provide(Socket.layerWebSocket(socketUrl)),
    Layer.provide(Socket.layerWebSocketConstructorGlobal),
    Layer.provide(RpcSerialization.layerJson),
  ),
}) {}

/**
 * Live list: existing notes first, then each new one as the server commits it.
 * The scan is outside `resumeNotes`, so notes already shown survive a restart.
 */
export const notesAtom = M0Client.runtime.atom(
  Stream.unwrap(
    Effect.gen(function* () {
      const client = yield* M0Client
      return resumeNotes((afterSeq) => client("WatchNotes", { afterSeq })).pipe(
        Stream.scan(
          (): ReadonlyArray<Note> => [],
          (notes, note) => [...notes, note],
        ),
      )
    }),
  ),
)

export const serverInfoAtom = M0Client.query("ServerInfo", undefined)

export const addNoteAtom = M0Client.mutation("AddNote")
