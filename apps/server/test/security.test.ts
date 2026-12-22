/**
 * Local security (M5 plan 2.6, pass criterion 3). The routes are listed from the server's own
 * route table, so a route added later is checked without changing this test.
 */
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer"
import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as HttpRouter from "effect/http/HttpRouter"
import * as Layer from "effect/Layer"
import { randomBytes } from "node:crypto"
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs"
import { createServer, request as httpRequest } from "node:http"
import { createServer as createProbe } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach } from "vitest"
import { Rejected } from "@c3code/contracts"
import { capabilitiesOf } from "../src/runtime/providers/index.ts"
import { Changes, McpConnections, Providers, Recheck, RouteTable, routes, WebFiles } from "../src/transport/http.ts"
import { EXCHANGE_PATH, LAUNCH_PATH, LAUNCH_SCRIPT_PATH, Security, SESSION_COOKIE } from "../src/transport/Security.ts"
import { redactRaw, REDACTED } from "../src/app/store/raw.ts"
import { ResultCheck } from "../src/app/resultCheck.ts"
import * as TeamStore from "../src/app/store/TeamStore.ts"
import { plan, task, World } from "./harness.ts"
import { noTerminals } from "./terminalWorld.ts"
import { rpcClient } from "./rpcClient.ts"

const freePort = () =>
  new Promise<number>((done) => {
    const probe = createProbe().listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as { port: number }
      probe.close(() => done(port))
    })
  })

/** The server's routes in this process, with a clock the test moves. */
const setup = Effect.fnUntraced(function* (options: { readonly ttlMs?: number } = {}) {
  const port = yield* Effect.promise(freePort)
  const dir = mkdtempSync(join(tmpdir(), "c3-security-"))
  yield* Effect.addFinalizer(() => Effect.sync(() => rmSync(dir, { recursive: true, force: true })))
  const launchCredential = randomBytes(32).toString("base64url")
  let now = 0
  const app = HttpRouter.serve(routes, { disableLogger: true }).pipe(
    Layer.provide(Layer.succeed(WebFiles, { dir: null })),
    Layer.provide(Layer.succeed(Recheck, { agent: () => Effect.succeed({ check: "unknown" }) })),
    Layer.provide(noTerminals),
    Layer.provide(Layer.succeed(Changes, { get: () => Effect.fail(new Rejected({ reason: "no repository" })) })),
    Layer.provide(
      Layer.succeed(Providers, {
        all: ["sim-a"],
        configured: ["sim-a"],
        capabilities: capabilitiesOf(),
        notices: () => [],
        unavailable: () => null,
        terminal: () => false,
        terminalGate: { access: "full", guarded: [] },
      }),
    ),
    Layer.provide(Security.layer({ port, launchCredential, ttlMs: options.ttlMs, now: () => now })),
    Layer.provideMerge(McpConnections.layer),
    Layer.provide(Layer.succeed(ResultCheck, { problem: () => null })),
    Layer.provideMerge(TeamStore.layerSqlite(join(dir, "c3code.db"), { capabilities: capabilitiesOf() })),
    Layer.provide(NodeHttpServer.layer(createServer, { host: "127.0.0.1", port })),
  )
  const context = yield* Layer.build(app)
  const table = yield* Effect.provide(RouteTable, context)
  const url = `http://127.0.0.1:${port}`
  return {
    port,
    url,
    launchCredential,
    table,
    tick: (ms: number) => {
      now += ms
    },
  }
})

interface Sent {
  readonly status: number
  readonly headers: Readonly<Record<string, string | ReadonlyArray<string> | undefined>>
  readonly body: string
}

/** node:http, because fetch() does not allow changing Host or sending an upgrade. */
const send = (
  url: string,
  path: string,
  options: {
    readonly method?: string
    readonly headers?: Readonly<Record<string, string>>
    readonly body?: string
  } = {},
) =>
  Effect.promise(
    () =>
      new Promise<Sent>((done, fail) => {
        const request = httpRequest(`${url}${path}`, { method: options.method ?? "GET", headers: options.headers })
        request.once("response", (response) => {
          let body = ""
          response.on("data", (chunk: Buffer) => (body += chunk.toString()))
          response.once("end", () => done({ status: response.statusCode ?? 0, headers: response.headers, body }))
        })
        // A WebSocket upgrade that is accepted: not expected in these checks.
        request.once("upgrade", (response, socket) => {
          socket.destroy()
          done({ status: response.statusCode ?? 101, headers: response.headers, body: "" })
        })
        request.once("error", fail)
        request.end(options.body)
      }),
  )

const upgrade = {
  connection: "Upgrade",
  upgrade: "websocket",
  "sec-websocket-version": "13",
  "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
}

/** A concrete path for each route, and every method it takes. */
const requests = (table: ReadonlyArray<{ readonly method: string; readonly path: string }>) =>
  table.flatMap(({ method, path }) => {
    const concrete = path.replace(/:[A-Za-z]+/g, "x")
    const methods = method === "*" ? ["GET", "POST", "DELETE"] : [method]
    return methods.map((m) => ({ method: m, path: concrete, route: `${method} ${path}` }))
  })

describe("C1, C6: every route", () => {
  it.live("is listed from the server's route table", () =>
    Effect.gen(function* () {
      const t = yield* setup()
      const listed = t.table.map((r) => `${r.method} ${r.path}`)
      // The routes this milestone adds. A new route is checked below without being named here.
      expect(listed).toEqual(
        expect.arrayContaining([
          "POST /mcp",
          "POST /user/command",
          "GET /user/teams/:teamId",
          "GET /rpc",
          `POST ${EXCHANGE_PATH}`,
          `GET ${LAUNCH_PATH}`,
          `GET ${LAUNCH_SCRIPT_PATH}`,
          "GET /",
          "GET /assets/:file",
        ]),
      )
    }).pipe(Effect.scoped),
  )

  it.live("says who calls each route (A2: one kind of caller per route)", () =>
    Effect.gen(function* () {
      const t = yield* setup()
      // Every method of one path has the same caller; everything not listed needs the user's session.
      const notUser = Object.fromEntries(t.table.filter((r) => r.caller !== "user").map((r) => [r.path, r.caller]))
      expect(notUser).toEqual({
        "/mcp": "agent",
        "/hook": "hook",
        [EXCHANGE_PATH]: "launch-credential",
        [LAUNCH_PATH]: "anyone",
        [LAUNCH_SCRIPT_PATH]: "anyone",
      })
    }).pipe(Effect.scoped),
  )

  it.live("rejects requests without credentials, with a wrong Host or with a foreign Origin", () =>
    Effect.gen(function* () {
      const t = yield* setup()
      const all = [...requests(t.table), { method: "GET", path: "/no-such-route", route: "none" }]
      // M7: the launch page and its script hold no data and need no session (plan 3.1).
      const open = new Set([`GET ${LAUNCH_PATH}`, `GET ${LAUNCH_SCRIPT_PATH}`])
      for (const r of all) {
        const plain = yield* send(t.url, r.path, { method: r.method })
        expect([r.route, r.method, plain.status]).toEqual([r.route, r.method, open.has(r.route) ? 200 : 401])
        for (const host of ["evil.example", `evil.example:${t.port}`, "127.0.0.1:1", `localhost:${t.port + 1}`]) {
          const sent = yield* send(t.url, r.path, { method: r.method, headers: { host } })
          expect([r.route, host, sent.status]).toEqual([r.route, host, 403])
        }
        for (const origin of ["http://evil.example", "null", `http://localhost:${t.port}`, "file://"]) {
          const sent = yield* send(t.url, r.path, { method: r.method, headers: { origin } })
          expect([r.route, origin, sent.status]).toEqual([r.route, origin, 403])
        }
      }
    }).pipe(Effect.scoped),
  )

  it.live("checks WebSocket upgrades before accepting them", () =>
    Effect.gen(function* () {
      const t = yield* setup()
      const session = (yield* send(t.url, EXCHANGE_PATH, {
        method: "POST",
        headers: { authorization: `Bearer ${t.launchCredential}` },
      })).body
      const token = (JSON.parse(session) as { token: string }).token
      const cases: ReadonlyArray<[string, Readonly<Record<string, string>>, number]> = [
        ["no credential", {}, 401],
        ["a made-up token", { authorization: `Bearer ${"x".repeat(43)}` }, 401],
        ["the launch credential", { authorization: `Bearer ${t.launchCredential}` }, 401],
        ["a foreign page", { authorization: `Bearer ${token}`, origin: "http://evil.example" }, 403],
        ["a wrong Host", { authorization: `Bearer ${token}`, host: "evil.example" }, 403],
        ["the user's session", { authorization: `Bearer ${token}` }, 101],
      ]
      for (const [name, headers, status] of cases) {
        expect([name, (yield* send(t.url, "/rpc", { headers: { ...upgrade, ...headers } })).status]).toEqual([
          name,
          status,
        ])
      }
    }).pipe(Effect.scoped),
  )
})

const exchange = (url: string, credential: string, headers: Readonly<Record<string, string>> = {}) =>
  send(url, EXCHANGE_PATH, { method: "POST", headers: { authorization: `Bearer ${credential}`, ...headers } })

describe("C1: the launch credential", () => {
  it.live("works once, for a session that works on HTTP and WebSocket RPC", () =>
    Effect.gen(function* () {
      const t = yield* setup()
      expect((yield* exchange(t.url, "y".repeat(43))).status).toBe(401)
      const first = yield* exchange(t.url, t.launchCredential)
      expect(first.status).toBe(200)
      const { token } = JSON.parse(first.body) as { token: string }
      expect((yield* exchange(t.url, t.launchCredential)).status).toBe(401)
      // Neither credential is the other.
      expect(token).not.toBe(t.launchCredential)
      const read = (credential: string) =>
        send(t.url, "/user/teams/team", { headers: { authorization: `Bearer ${credential}` } })
      expect((yield* read(t.launchCredential)).status).toBe(401)
      expect((yield* read(token)).status).toBe(200)

      const client = yield* rpcClient(t.port, token)
      expect(yield* client.ListTeams({})).toEqual([])
      const providers = yield* client.ListProviders({})
      expect(providers.map((p) => [p.provider, p.available, p.capabilities.gateStrength])).toEqual([
        ["sim-a", true, "full"],
      ])
      // Strict decoding applies on the WebSocket too: the typed client cannot send an extra field.
      const raw = (payload: unknown) =>
        Effect.promise(
          () =>
            new Promise<{ _tag: string }>((done, fail) => {
              const ws = new WebSocket(`ws://127.0.0.1:${t.port}/rpc`, {
                headers: { authorization: `Bearer ${token}` },
              } as never)
              ws.addEventListener("open", () =>
                ws.send(JSON.stringify({ _tag: "Request", id: "1", tag: "ListTeams", payload, headers: [] })),
              )
              ws.addEventListener("message", (message) => {
                done((JSON.parse(String(message.data)) as { exit: { _tag: string } }).exit)
                ws.close()
              })
              ws.addEventListener("error", () => fail(new Error("websocket error")))
            }),
        )
      expect((yield* raw({}))._tag).toBe("Success")
      expect((yield* raw({ extra: 1 }))._tag).toBe("Failure")
    }).pipe(Effect.scoped),
  )

  it.live("cannot be used after five minutes, even the first time", () =>
    Effect.gen(function* () {
      const t = yield* setup()
      t.tick(5 * 60_000 + 1)
      expect((yield* exchange(t.url, t.launchCredential)).status).toBe(401)
    }).pipe(Effect.scoped),
  )

  it.live("gives a browser only an HttpOnly, SameSite=Strict cookie, and the cookie works", () =>
    Effect.gen(function* () {
      const t = yield* setup()
      const browser = yield* exchange(t.url, t.launchCredential, { origin: t.url })
      expect(browser.status).toBe(200)
      expect(JSON.parse(browser.body)).toEqual({})
      const cookie = String(browser.headers["set-cookie"])
      expect(cookie).toMatch(new RegExp(`^${SESSION_COOKIE}=[A-Za-z0-9_-]{43}; HttpOnly; SameSite=Strict; Path=/`))
      const pair = cookie.split(";")[0]!
      expect((yield* send(t.url, "/user/teams/team", { headers: { cookie: pair, origin: t.url } })).status).toBe(200)
      expect(
        (yield* send(t.url, "/user/teams/team", { headers: { cookie: pair, origin: "http://evil.example" } })).status,
      ).toBe(403)
      expect((yield* send(t.url, "/rpc", { headers: { ...upgrade, cookie: pair, origin: t.url } })).status).toBe(101)
    }).pipe(Effect.scoped),
  )
})

describe("C1: files and secrets", () => {
  let world: World | null = null
  afterEach(async () => {
    await world?.cleanup()
    world = null
  })

  it("refuses to start when the data directory can be read by others", async () => {
    world = new World({ plan: plan([task("api")]) })
    mkdirSync(world.dataDir, { mode: 0o755 })
    await expect(world.start()).rejects.toThrow(/refusing to start: .*mode 755/)
  })

  it.each([["git push; ls"], [""], ["--force"]])(
    "O6: refuses to start when %j is on the guarded list",
    async (entry) => {
      world = new World({ plan: plan([task("api")]) })
      await expect(world.start({ terminal: { workers: {}, guarded: [entry] } })).rejects.toThrow(
        /refusing to start: terminal.guarded in the config/,
      )
    },
  )

  it("refuses to start with a work limit it cannot use, instead of guessing one", async () => {
    world = new World({ plan: plan([task("api")]) })
    await expect(world.start({ workLimitMinutes: 0 })).rejects.toThrow(
      /refusing to start: workLimitMinutes in the config must be a whole number from 1 to 1440/,
    )
  })

  it("refuses to start with an unknown terminal access mode, instead of guessing one", async () => {
    world = new World({ plan: plan([task("api")]) })
    await expect(world.start({ terminal: { workers: {}, access: "atuo" as "auto" } })).rejects.toThrow(
      /refusing to start: terminal.access in the config must be full, auto, ask: "atuo"/,
    )
  })

  it("keeps the data directory 0700 and its files 0600", async () => {
    world = new World({ plan: plan([task("api")]) })
    await world.start()
    await world.begin()
    await world.untilTeam("a worker", (t) => t.agents["w-api"]?.ready === true)
    expect(statSync(world.dataDir).mode & 0o777).toBe(0o700)
    const files = readdirSync(world.dataDir)
    expect(files).toEqual(expect.arrayContaining(["c3code.db", "c3code.db-wal", "launch-credential"]))
    // Folders 0700, files 0600. O5: the `c3code` command is the one file that runs.
    for (const file of files) {
      const info = statSync(join(world.dataDir, file))
      expect([file, info.mode & 0o777]).toEqual([file, info.isDirectory() ? 0o700 : 0o600])
    }
    expect(statSync(join(world.dataDir, "bin", "c3code")).mode & 0o777).toBe(0o700)
  })

  it("puts no credential or API key in the output, the database or other files", async () => {
    const apiKey = `sk-ant-api03-${randomBytes(24).toString("base64url")}`
    world = new World({ plan: plan([task("api")]) })
    await world.start({ providerEnv: { "sim-a": { ANTHROPIC_API_KEY: apiKey }, "sim-b": { OPENAI_API_KEY: apiKey } } })
    await world.begin()
    await world.untilTeam("the result", (t) => t.results.api !== undefined)
    await world.killServer()
    // M7: the used launch credential was replaced in its file by a new, unused one.
    const renewed = readFileSync(world.tokenPath, "utf8")
    expect(renewed).not.toBe(world.launchCredential)
    const secrets = [...world.tokens(), world.userToken, world.launchCredential, renewed, apiKey]
    const files = readdirSync(world.dir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name))
      // The test's own server config, which is where the API key was given.
      .filter((file) => file !== join(world!.dir, "config.json"))
    for (const secret of secrets) {
      expect(world.output.includes(secret)).toBe(false)
      const found = files.filter((file) => readFileSync(file).includes(secret))
      // Only the current launch credential's own file holds it; the used one is nowhere.
      expect(found).toEqual(secret === renewed ? [world.tokenPath] : [])
    }
  })
})

describe("C1: removing secrets from raw messages", () => {
  it("removes known secrets and shapes of API keys, and says where", () => {
    const secret = randomBytes(32).toString("base64url")
    const text = `{"token":"${secret}","key":"sk-ant-api03-${"a".repeat(30)}","auth":"Bearer ${"b".repeat(40)}"}`
    const { text: kept, redactions } = redactRaw(text, [secret, "short"])
    expect(kept).not.toContain(secret)
    expect(kept).not.toContain("a".repeat(30))
    expect(kept).not.toContain("b".repeat(40))
    expect(redactions.length).toBe(3)
    for (const at of redactions) expect(kept.slice(at, at + REDACTED.length)).toBe(REDACTED)
  })
})
