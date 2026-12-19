/**
 * Local security (release-plan 2.1, M5 plan 2.6).
 *
 *   - The server listens on 127.0.0.1 only (main.ts has no option to change that).
 *   - A one-time launch credential is written to a file only this user can read. A client
 *     exchanges it once, within five minutes, at POST /auth/session for a session: a
 *     browser gets an HttpOnly, SameSite=Strict cookie; a client without an Origin header
 *     also gets the session token to send as `Authorization: Bearer`.
 *   - Every HTTP request and WebSocket upgrade is checked here first: Host must be
 *     127.0.0.1:<port> or localhost:<port>; an Origin, when sent, must be that same origin;
 *     and the caller must be authenticated. /mcp is checked by the agents' own credential
 *     (transport/mcp.ts) and /auth/session by the launch credential.
 *   - Sessions are kept in memory: a restart makes a new launch credential.
 *   - M7: once the launch credential is used, or expires unused, a new one replaces it in
 *     the same file, so `pnpm c3code open` works again without a restart. GET /auth/launch
 *     (a fixed page and its script) is not checked for a session either: it is what turns
 *     the credential into the browser's cookie (M7 plan 3.1).
 */
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as HttpRouter from "effect/http/HttpRouter"
import * as HttpServerRequest from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Layer from "effect/Layer"
import { createHash, randomBytes, timingSafeEqual } from "node:crypto"
import { HOOK_PATH } from "../infra/hooks/script.ts"

export const SESSION_COOKIE = "c3code_session"
export const LAUNCH_CREDENTIAL_TTL_MS = 5 * 60_000

/** Paths that are not checked for a user session; each has its own credential. */
export const AGENT_PATH = "/mcp"
export const EXCHANGE_PATH = "/auth/session"
export const LAUNCH_PATH = "/auth/launch"
export const LAUNCH_SCRIPT_PATH = "/auth/launch.js"

/**
 * Who calls each route, and with what (ARCHITECTURE-PLAN.md 2.1 rule 7). A route accepts
 * one kind of caller. Every route the server registers must be listed here, or the server
 * does not start (transport/http.ts), and `guard` checks a session only for "user".
 *   user               the user's session (cookie, or Bearer for non-browser clients)
 *   agent              a launch's own credential (Bearer), checked by the MCP route
 *   launch-credential  the one-time launch credential, exchanged for a session
 *   anyone             a fixed page or script with no data; only Host and Origin are checked
 *   hook               O4: a terminal launch's hook token (Bearer), checked by the hook route;
 *                      it can report what its own CLI does and (O6) ask the user about it
 */
export type Caller = "user" | "agent" | "hook" | "launch-credential" | "anyone"
export const ROUTE_CALLERS: Readonly<Record<string, Caller>> = {
  [AGENT_PATH]: "agent",
  [HOOK_PATH]: "hook",
  [EXCHANGE_PATH]: "launch-credential",
  [LAUNCH_PATH]: "anyone",
  [LAUNCH_SCRIPT_PATH]: "anyone",
  "/rpc": "user",
  "/user/command": "user",
  "/user/teams/:teamId": "user",
  "/user/running": "user",
  "/": "user",
  "/assets/:file": "user",
}

const digest = (text: string) => createHash("sha256").update(text).digest()
const same = (a: string, b: Buffer) => timingSafeEqual(digest(a), b)

export const newSecret = () => randomBytes(32).toString("base64url")

export class Security extends Context.Service<
  Security,
  {
    readonly port: number
    /** Uses the launch credential up. Returns a new session token, or null. */
    readonly exchange: (credential: string) => string | null
    readonly isSession: (token: string) => boolean
  }
>()("c3code/Security") {
  static readonly layer = (options: {
    readonly port: number
    readonly launchCredential: string
    readonly ttlMs?: number | undefined
    readonly now?: () => number
    /** M7: called with each new launch credential, to write it where `open` reads it. */
    readonly renew?: (credential: string) => void
  }) =>
    Layer.effect(
      Security,
      Effect.gen(function* () {
        const now = options.now ?? Date.now
        const ttl = options.ttlMs ?? LAUNCH_CREDENTIAL_TTL_MS
        let deadline = now() + ttl
        let launch: Buffer | null = digest(options.launchCredential)
        const renew = () => {
          if (options.renew === undefined) return
          const next = newSecret()
          launch = digest(next)
          deadline = now() + ttl
          options.renew(next)
        }
        // An unused credential that expired is replaced too.
        const timer = setInterval(() => now() > deadline && renew(), Math.min(ttl, 30_000))
        timer.unref()
        yield* Effect.addFinalizer(() => Effect.sync(() => clearInterval(timer)))
        // Only hashes are kept, so a memory dump of the map does not give a session away.
        const sessions = new Set<string>()
        return {
          port: options.port,
          exchange: (credential) => {
            const expected = launch
            if (expected === null || !same(credential, expected)) return null
            // Used once, even when it has expired.
            launch = null
            const expired = now() > deadline
            renew()
            if (expired) return null
            const token = newSecret()
            sessions.add(digest(token).toString("hex"))
            return token
          },
          isSession: (token) => sessions.has(digest(token).toString("hex")),
        }
      }),
    )
}

export const bearer = (request: HttpServerRequest.HttpServerRequest): string | null =>
  /^Bearer ([A-Za-z0-9_-]{20,})$/.exec(request.headers.authorization ?? "")?.[1] ?? null

const cookie = (request: HttpServerRequest.HttpServerRequest): string | null => {
  for (const part of (request.headers.cookie ?? "").split(";")) {
    const [name, ...rest] = part.trim().split("=")
    if (name === SESSION_COOKIE) return rest.join("=")
  }
  return null
}

/** The user's session from the cookie or the Authorization header. */
export const isUser = (request: HttpServerRequest.HttpServerRequest) =>
  Effect.map(Security, (security) => {
    const token = bearer(request) ?? cookie(request)
    return token !== null && security.isSession(token)
  })

const status = (code: number) => HttpServerResponse.empty({ status: code })

const pathOf = (url: string) => {
  try {
    return new URL(url, "http://127.0.0.1").pathname
  } catch {
    return null
  }
}

/** True when Host and Origin show the request came to this server from itself. */
export const isLocal = (request: HttpServerRequest.HttpServerRequest, port: number) => {
  const { host, origin } = request.headers
  if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return false
  // A web page on another site, a sandboxed frame ("null") or file:// all send another Origin.
  return origin === undefined || origin === `http://${host}`
}

/**
 * Runs before routing, for every request, including WebSocket upgrades and paths with no
 * route: Host and Origin first (403), then the user's session (401).
 */
export const guard = HttpRouter.middleware(
  Effect.gen(function* () {
    const security = yield* Security
    return (httpEffect) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest
        if (!isLocal(request, security.port)) return status(403)
        const path = pathOf(request.url)
        if (path === null) return status(400)
        // Only exact paths are listed for callers other than the user (transport/http.ts checks).
        const caller = Object.hasOwn(ROUTE_CALLERS, path) ? ROUTE_CALLERS[path] : "user"
        if (caller !== "user") return yield* httpEffect
        if (!(yield* isUser(request))) {
          // The app's own address says how to get a session; nothing else is given away.
          return path === "/"
            ? HttpServerResponse.text("请运行 pnpm c3code open 打开 C3Code。\n", {
                status: 401,
                headers: { "cache-control": "no-store" },
              })
            : status(401)
        }
        return yield* httpEffect
      })
  }),
  { global: true },
)

/** POST /auth/session: the launch credential, once, for a session. */
export const exchangeRoute = HttpRouter.add(
  "POST",
  EXCHANGE_PATH,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    const security = yield* Security
    const credential = bearer(request)
    const token = credential === null ? null : security.exchange(credential)
    if (token === null) return status(401)
    const cookieHeader = `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/`
    // A browser always sends Origin on this POST, and gets only the cookie.
    const body = request.headers.origin === undefined ? { token } : {}
    return HttpServerResponse.jsonUnsafe(body, { headers: { "set-cookie": cookieHeader, "cache-control": "no-store" } })
  }),
)
