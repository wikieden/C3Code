import { M0Rpcs, resumeNotes } from "@m0/contracts"
import { describe, expect, it } from "@effect/vitest"
import * as Chunk from "effect/Chunk"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as Layer from "effect/Layer"
import * as Scope from "effect/Scope"
import * as RpcClient from "effect/rpc/RpcClient"
import * as RpcSerialization from "effect/rpc/RpcSerialization"
import * as Socket from "effect/socket/Socket"
import * as Stream from "effect/Stream"
import { createServer } from "node:net"
import { makeLayer } from "../src/server.ts"
import { tempDb } from "./helpers.ts"

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const s = createServer()
    s.once("error", reject)
    s.listen(0, "127.0.0.1", () => {
      const address = s.address()
      s.close(() =>
        typeof address === "object" && address !== null ? resolve(address.port) : reject(new Error("no port")),
      )
    })
  })

/** Minimal MCP client over Streamable HTTP, enough to call one tool. */
const mcp = (base: string) => {
  let session: string | undefined
  let id = 0
  const post = async (body: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
        ...(session ? { "mcp-session-id": session } : {}),
        ...headers,
      },
      body: JSON.stringify(body),
    })
    session ??= res.headers.get("mcp-session-id") ?? undefined
    const text = await res.text()
    return { status: res.status, json: text === "" ? undefined : (JSON.parse(text) as Record<string, any>) }
  }
  return {
    post,
    init: async () => {
      const r = await post({
        jsonrpc: "2.0",
        id: ++id,
        method: "initialize",
        params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "m0-test", version: "0" } },
      })
      await post({ jsonrpc: "2.0", method: "notifications/initialized" })
      return r
    },
    call: (name: string, args: unknown) =>
      post({ jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name, arguments: args } }),
  }
}

/** Raw Effect RPC JSON frames over WebSocket, bypassing the typed client's encoding. */
const rawRpc = (url: string) =>
  new Promise<{
    call: (tag: string, payload: unknown) => Promise<Record<string, any>>
    close: () => void
  }>((resolve, reject) => {
    const ws = new WebSocket(url)
    const pending = new Map<string, (msg: Record<string, any>) => void>()
    let id = 1000
    ws.addEventListener("error", () => reject(new Error("websocket error")))
    ws.addEventListener("message", (event) => {
      const parsed = JSON.parse(String(event.data)) as Record<string, any> | Array<Record<string, any>>
      for (const msg of Array.isArray(parsed) ? parsed : [parsed]) {
        const done = pending.get(String(msg.requestId))
        if (done) {
          pending.delete(String(msg.requestId))
          done(msg)
        }
      }
    })
    ws.addEventListener("open", () =>
      resolve({
        call: (tag, payload) =>
          new Promise((done) => {
            const requestId = String(++id)
            pending.set(requestId, done)
            ws.send(JSON.stringify({ _tag: "Request", id: requestId, tag, payload, headers: [] }))
          }),
        close: () => ws.close(),
      }),
    )
  })

const valid = { commandId: "web-1", text: "from web", origin: { source: "web" as const, client: "e2e" } }

describe("web → Effect RPC → SQLite → live update, plus MCP", () => {
  it.live(
    "both entry points commit through one path and every subscriber sees both",
    () =>
      Effect.gen(function* () {
        const port = yield* Effect.promise(freePort)
        const base = `http://127.0.0.1:${port}`
        yield* Layer.build(makeLayer({ host: "127.0.0.1", port, dbPath: tempDb() }))

        // Build the protocol in the test's scope so the socket stays open after `make`.
        const protocol = yield* Layer.build(
          RpcClient.layerProtocolSocket().pipe(
            Layer.provide(Socket.layerWebSocket(`ws://127.0.0.1:${port}/rpc`)),
            Layer.provide(Socket.layerWebSocketConstructorGlobal),
            Layer.provide(RpcSerialization.layerJson),
          ),
        )
        const client = yield* RpcClient.make(M0Rpcs).pipe(Effect.provide(protocol))

        const info = yield* client.ServerInfo()
        expect(info.node).toBe(process.version)

        const live = yield* client.WatchNotes({ afterSeq: 0 }).pipe(Stream.take(2), Stream.runCollect, Effect.forkChild)
        yield* Effect.sleep("50 millis")

        const fromWeb = yield* client.AddNote(valid)
        expect(fromWeb).toMatchObject({ seq: 1, source: "web", text: "from web" })

        const m = mcp(base)
        const init = yield* Effect.promise(m.init)
        expect(init.json?.result?.serverInfo?.name).toBe("m0-spike")
        const tool = yield* Effect.promise(() => m.call("add_note", { text: "from mcp" }))
        expect(tool.json?.result?.structuredContent).toMatchObject({ seq: 2, source: "mcp" })

        const seen = Chunk.toReadonlyArray(Chunk.fromIterable(yield* Fiber.join(live)))
        expect(seen.map((n) => [n.seq, n.source])).toEqual([
          [1, "web"],
          [2, "mcp"],
        ])

        // The typed client encodes the payload with the schema, which drops unknown
        // fields before sending. So a typed caller cannot even send them.
        const typedExtra = yield* Effect.exit(
          client.AddNote({ ...valid, commandId: "typed-extra", deniedPaths: ["/"] } as typeof valid),
        )
        expect(Exit.isSuccess(typedExtra)).toBe(true)

        // Decoding rule 1 at the server's RPC boundary (Rpc.ParseOptions annotation),
        // tested with raw frames, as an older server would receive them from a newer client.
        const raw = yield* Effect.promise(() => rawRpc(`ws://127.0.0.1:${port}/rpc`))
        const ok = yield* Effect.promise(() => raw.call("AddNote", { ...valid, commandId: "raw-ok", text: "raw ok" }))
        expect(ok._tag).toBe("Exit")
        expect(ok.exit?._tag).toBe("Success")
        const extraTop = yield* Effect.promise(() =>
          raw.call("AddNote", { ...valid, commandId: "raw-top", deniedPaths: ["/"] }),
        )
        const extraNested = yield* Effect.promise(() =>
          raw.call("AddNote", { ...valid, commandId: "raw-nested", origin: { ...valid.origin, sandbox: "off" } }),
        )
        expect(extraTop.exit?._tag).toBe("Failure")
        expect(extraNested.exit?._tag).toBe("Failure")
        expect(JSON.stringify(extraNested)).toContain("sandbox")
        raw.close()

        // ...and at the MCP boundary (Tool.Strict annotation).
        const extraTool = yield* Effect.promise(() => m.call("add_note", { text: "x", extra: 1 }))
        expect(extraTool.json?.error?.code).toBe(-32602)

        // The rejected calls wrote nothing: web, mcp, typed-extra and raw-ok only.
        const list = yield* Effect.promise(() => m.call("list_notes", { limit: 10 }))
        const texts = (JSON.parse(list.json?.result?.content?.[0]?.text ?? "[]") as Array<{ text: string }>).map(
          (n) => n.text,
        )
        expect(texts.toSorted()).toEqual(["from mcp", "from web", "from web", "raw ok"])

        // A browser page on another origin must not reach MCP.
        const foreign = yield* Effect.promise(() =>
          mcp(base).post({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { origin: "http://evil.example" }),
        )
        expect(foreign.status).toBe(403)
      }).pipe(Effect.scoped),
    30_000,
  )

  it.live(
    "a subscription resumes after a server restart with no gap or duplicate",
    () =>
      Effect.gen(function* () {
        const port = yield* Effect.promise(freePort)
        const options = { host: "127.0.0.1", port, dbPath: tempDb() }
        const startServer = Effect.gen(function* () {
          const scope = yield* Scope.make()
          yield* Layer.build(makeLayer(options)).pipe(Effect.provideService(Scope.Scope, scope))
          return scope
        })
        const add = (text: string) =>
          Effect.promise(async () => {
            const m = mcp(`http://127.0.0.1:${port}`)
            await m.init()
            return m.call("add_note", { text })
          })

        const first = yield* startServer
        const protocol = yield* Layer.build(
          RpcClient.layerProtocolSocket({ retryTransientErrors: true }).pipe(
            Layer.provide(Socket.layerWebSocket(`ws://127.0.0.1:${port}/rpc`)),
            Layer.provide(Socket.layerWebSocketConstructorGlobal),
            Layer.provide(RpcSerialization.layerJson),
          ),
        )
        const client = yield* RpcClient.make(M0Rpcs).pipe(Effect.provide(protocol))
        const received: Array<number> = []
        const live = yield* resumeNotes((afterSeq) => client.WatchNotes({ afterSeq })).pipe(
          Stream.tap((note) => Effect.sync(() => received.push(note.seq))),
          Stream.take(4),
          Stream.runDrain,
          Effect.forkChild,
        )
        yield* add("one")
        yield* add("two")
        while (received.length < 2) yield* Effect.sleep("20 millis")
        yield* Scope.close(first, Exit.void)

        const second = yield* startServer
        // Committed before the client is back, so it must come from the database.
        yield* add("three")
        yield* add("four")
        yield* Fiber.join(live)
        expect(received).toEqual([1, 2, 3, 4])
        yield* Scope.close(second, Exit.void)
      }).pipe(Effect.scoped),
    30_000,
  )
})
