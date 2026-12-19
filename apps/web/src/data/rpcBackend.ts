/**
 * The real backend: M5's Effect RPC over WebSocket at /rpc, on the address the page came
 * from. The browser sends the session cookie with the upgrade; Host and Origin are checked
 * by the server (M5 plan 2.6). Nothing here stores or reads a credential.
 */
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Layer from "effect/Layer"
import * as ManagedRuntime from "effect/ManagedRuntime"
import * as RpcClient from "effect/rpc/RpcClient"
import type { RpcClientError } from "effect/rpc/RpcClientError"
import * as RpcSerialization from "effect/rpc/RpcSerialization"
import * as Socket from "effect/socket/Socket"
import * as Stream from "effect/Stream"
import { C3Rpcs } from "@c3code/contracts"
import type { Answer, Backend, CommandOutcome, Session, WatchEnd } from "./backend.ts"

type C3Client = RpcClient.FromGroup<typeof C3Rpcs, RpcClientError>

class Client extends Context.Service<Client, C3Client>()("c3code/web/Client") {}

const reason = (error: unknown): string =>
  typeof error === "object" && error !== null && "reason" in error && typeof error.reason === "string"
    ? error.reason
    : "connection"

/**
 * Asks whether the server still knows this browser. A browser cannot read the status of a
 * refused WebSocket upgrade, so a plain request to the same path tells: 401 means the
 * session is gone (for example after a server restart).
 */
const pageSession = async (): Promise<Session> => {
  try {
    const response = await fetch("/rpc", { credentials: "same-origin", cache: "no-store" })
    return response.status === 401 ? "gone" : "ok"
  } catch {
    return "unreachable"
  }
}

/** Only for tests outside a browser, which has no cookie jar and no page address. */
export interface RpcOptions {
  /** A WebSocket that carries the session some other way (a header in Node). */
  readonly webSocket?: Layer.Layer<Socket.WebSocketConstructor>
  /** Whether the session is still known; by default a request to the page's own `/rpc`. */
  readonly session?: () => Promise<Session>
}

export const makeRpcBackend = (
  location: { readonly protocol: string; readonly host: string },
  options: RpcOptions = {},
): Backend => {
  const url = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/rpc`
  const session = options.session ?? pageSession
  const protocol = RpcClient.layerProtocolSocket({ retryTransientErrors: true }).pipe(
    Layer.provide(Socket.layerWebSocket(url)),
    Layer.provide(options.webSocket ?? Socket.layerWebSocketConstructorGlobal),
    Layer.provide(RpcSerialization.layerJson),
  )
  const runtime = ManagedRuntime.make(Layer.effect(Client)(RpcClient.make(C3Rpcs)).pipe(Layer.provide(protocol)))
  const withClient = <A, E>(f: (client: C3Client) => Effect.Effect<A, E>) =>
    Effect.gen(function* () {
      return yield* f(yield* Client)
    })
  const run = <A, E>(f: (client: C3Client) => Effect.Effect<A, E>) => runtime.runPromise(withClient(f))

  /** Runs a stream until it ends or is stopped, and says why it ended. */
  const follow = <A, E>(
    stream: (client: C3Client) => Stream.Stream<A, E>,
    each: (value: A) => Effect.Effect<void>,
    onEnd: (end: WatchEnd) => void,
  ) => {
    let stopped = false
    const fiber = runtime.runFork(withClient((client) => stream(client).pipe(Stream.runForEach(each))))
    fiber.addObserver((exit) => {
      if (stopped) return
      if (exit._tag === "Success") return onEnd({ _tag: "closed" })
      void session().then((s) => onEnd(s === "gone" ? { _tag: "session" } : ({ _tag: "error" } satisfies WatchEnd)))
    })
    return () => {
      stopped = true
      void runtime.runPromise(Fiber.interrupt(fiber))
    }
  }
  /** A request that can be refused. A lost connection is a failure, too. */
  const ask = <A, E>(f: (client: C3Client) => Effect.Effect<A, E>): Promise<Answer<A>> =>
    run(f).then(
      (result) => ({ ok: true, result }),
      (error: unknown) => ({ ok: false, reason: reason(error) }),
    )

  return {
    kind: "server",
    session,
    listTeams: () => run((client) => client.ListTeams({})),
    listProviders: () => run((client) => client.ListProviders({})),
    getTeam: (teamId) => run((client) => client.GetTeam({ teamId })),
    command: (request) =>
      run((client) =>
        client.Command(request).pipe(
          Effect.map((result): CommandOutcome => ({ ok: true, result })),
          Effect.catch((error) => Effect.succeed<CommandOutcome>({ ok: false, reason: reason(error) })),
        ),
      ),
    watchTeam: (teamId, afterSeq, onEntry, onEnd) =>
      follow(
        (client) => client.WatchTeam({ teamId, afterSeq }),
        (entry) => Effect.sync(() => onEntry(entry)),
        onEnd,
      ),
    getChanges: (teamId) => run((client) => client.GetChanges({ teamId })),
    watchTerminal: (target, onFrame, onEnd) =>
      follow(
        (client) => client.WatchTerminal(target),
        (frame) => Effect.promise(() => onFrame(frame)),
        onEnd,
      ),
    listHooks: () => run((client) => client.ListHooks({})),
    planHooks: (provider, action) => ask((client) => client.PlanHooks({ provider, action })),
    applyHooks: ({ provider, action, seen }) => ask((client) => client.ApplyHooks({ provider, action, seen })),
    writeTerminal: (request) => ask((client) => client.WriteTerminal(request)),
    resizeTerminal: (request) => ask((client) => client.ResizeTerminal(request)),
  }
}
