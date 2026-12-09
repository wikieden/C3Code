/**
 * The user's API. Clients use Effect RPC over WebSocket at /rpc (the contracts' `C3Rpcs`);
 * non-browser clients and tests may also use POST /user/command and GET /user/teams/:teamId.
 * Every route here is behind `guard` (Security.ts): Host, Origin and the user's
 * session are checked before any of this runs.
 */
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as HttpRouter from "effect/http/HttpRouter"
import * as HttpServerRequest from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Layer from "effect/Layer"
import * as PubSub from "effect/PubSub"
import * as RpcSerialization from "effect/rpc/RpcSerialization"
import * as RpcServer from "effect/rpc/RpcServer"
import * as Stream from "effect/Stream"
import {
  C3Rpcs,
  type Capabilities,
  type ChangesView,
  type NoticeId,
  type Provider,
  Rejected,
  StrictParse,
  type UnavailableReason,
  type UserRequest,
  UserRequest as UserRequestSchema,
} from "@c3code/contracts"
import { TeamStore } from "../app/store/TeamStore.ts"

/** Re-checks an agent's processes. The server supplies the result, never the caller. */
export class Recheck extends Context.Service<
  Recheck,
  { readonly agent: (teamId: string, agentId: string) => Effect.Effect<unknown, Rejected> }
>()("c3code/Recheck") {}

/** M6: the merged result's changes and the current conflict, read from git when asked. */
export class Changes extends Context.Service<
  Changes,
  { readonly get: (teamId: string) => Effect.Effect<ChangesView, Rejected> }
>()("c3code/Changes") {}

/** The providers this server knows, with what each declares, for ListProviders. */
export class Providers extends Context.Service<
  Providers,
  {
    readonly all: ReadonlyArray<Provider>
    readonly configured: ReadonlyArray<string>
    readonly capabilities: (provider: Provider) => Capabilities
    /** M7: what to tell the user before it starts, as fixed codes. */
    readonly notices: (provider: Provider) => ReadonlyArray<NoticeId>
    /** M7: why it cannot be used, or null. */
    readonly unavailable: (provider: Provider) => UnavailableReason | null
  }
>()("c3code/Providers") {}

const runCommand = Effect.fnUntraced(function* (body: typeof UserRequest.Type) {
  const store = yield* TeamStore
  const recheck = yield* Recheck
  if (body.command._tag === "RecheckAgent") return yield* recheck.agent(body.teamId, body.command.agentId)
  return yield* store
    .execute(body.teamId, { _tag: "User" }, body.requestId, body.command)
    .pipe(Effect.catchTags({ SqlError: Effect.die, SchemaError: Effect.die }))
})

export const httpUserRoutes = Layer.mergeAll(
  HttpRouter.add(
    "POST",
    "/user/command",
    Effect.gen(function* () {
      const body = yield* HttpServerRequest.schemaBodyJson(UserRequestSchema, StrictParse)
      return HttpServerResponse.jsonUnsafe({ result: yield* runCommand(body) })
    }).pipe(
      Effect.catchTags({
        Rejected: (error) => Effect.succeed(HttpServerResponse.jsonUnsafe({ rejected: error.reason }, { status: 409 })),
        SchemaError: () => Effect.succeed(HttpServerResponse.empty({ status: 400 })),
        HttpServerError: () => Effect.succeed(HttpServerResponse.empty({ status: 400 })),
      }),
    ),
  ),
  HttpRouter.add(
    "GET",
    "/user/teams/:teamId",
    Effect.gen(function* () {
      const store = yield* TeamStore
      const { teamId = "" } = yield* HttpRouter.params
      const { seq, team } = yield* store.snapshot(teamId)
      return HttpServerResponse.jsonUnsafe({ seq, team, events: yield* store.events(teamId) })
    }).pipe(Effect.orDie),
  ),
)

const RpcHandlers = C3Rpcs.toLayer(
  Effect.gen(function* () {
    const store = yield* TeamStore
    const recheck = yield* Recheck
    const providers = yield* Providers
    const changes = yield* Changes
    const services = Context.make(TeamStore, store).pipe(Context.add(Recheck, recheck))
    return C3Rpcs.of({
      Command: (body) => Effect.provideContext(runCommand(body), services),
      GetTeam: ({ teamId }) =>
        store.snapshot(teamId).pipe(Effect.catchTags({ SqlError: Effect.die, SchemaError: Effect.die })),
      // Subscribes before reading the saved events, so nothing committed in between is missed.
      WatchTeam: ({ teamId, afterSeq }) =>
        Stream.unwrap(
          Effect.gen(function* () {
            const subscription = yield* PubSub.subscribe(store.committed)
            const past = yield* Effect.orDie(store.events(teamId, afterSeq))
            const last = past.at(-1)?.seq ?? afterSeq
            const next = Stream.fromSubscription(subscription).pipe(
              Stream.filter((entry) => entry.teamId === teamId && entry.seq > last),
              Stream.map(({ seq, event, at }) => ({ seq, event, at })),
            )
            return Stream.concat(Stream.fromIterable(past), next)
          }),
        ),
      GetChanges: ({ teamId }) => changes.get(teamId),
      ListTeams: () => Effect.orDie(store.teamIds),
      ListProviders: () =>
        Effect.succeed(
          providers.all.map((provider) => ({
            provider,
            capabilities: providers.capabilities(provider),
            available: providers.configured.includes(provider) && providers.unavailable(provider) === null,
            notices: providers.notices(provider),
            unavailableReason: providers.unavailable(provider),
          })),
        ),
    })
  }),
)

/** Effect RPC over WebSocket. The upgrade request passes `guard` like any other. */
export const rpcRoutes = RpcServer.layerHttp({ group: C3Rpcs, path: "/rpc", protocol: "websocket" }).pipe(
  Layer.provide(RpcHandlers),
  Layer.provide(RpcSerialization.layerJson),
)
