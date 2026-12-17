/**
 * The server's HTTP routes. Agents use /mcp with their launch's credential; the user uses
 * /rpc (WebSocket) or /user with a session from /auth/session. `guard` runs before any of
 * them. Every route is registered through `RouteTable`, so the security test lists them
 * from the server itself and a new route is checked without changing the test. Each one
 * must say who calls it in ROUTE_CALLERS (Security.ts).
 */
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as HttpRouter from "effect/http/HttpRouter"
import * as Layer from "effect/Layer"
import { type Caller, exchangeRoute, guard, ROUTE_CALLERS } from "./Security.ts"
import { hookRoutes } from "./hook.ts"
import { mcpRoutes } from "./mcp.ts"
import { httpUserRoutes, rpcRoutes } from "./user.ts"
import { webRoutes } from "./web.ts"

export { agentChannel, CurrentAgent, McpConnections, type ToolCall } from "./mcp.ts"
export { Changes, Providers, Recheck } from "./user.ts"
export { DEFAULT_WEB_DIR, WebFiles } from "./web.ts"
export { REQUEST_ID_DESCRIPTION } from "@c3code/contracts"

export interface RouteEntry {
  readonly method: string
  readonly path: string
  readonly caller: Caller
}

/** The caller a route declared in ROUTE_CALLERS. A route that declares none stops the server. */
const callerOf = (path: string): Caller => {
  const caller = Object.hasOwn(ROUTE_CALLERS, path) ? ROUTE_CALLERS[path] : undefined
  if (caller === undefined) throw new Error(`route ${path} does not say who calls it (ROUTE_CALLERS in Security.ts)`)
  // `guard` matches exact paths, so only the user's routes may have parameters.
  if (caller !== "user" && path.includes(":")) throw new Error(`route ${path}: only user routes may have parameters`)
  return caller
}

/** Every route the server registered. */
export class RouteTable extends Context.Service<RouteTable, Array<RouteEntry>>()("c3code/RouteTable") {}

/** An HttpRouter that records each route it is given, on top of the server's router. */
const recording = Layer.effect(HttpRouter.HttpRouter)(
  Effect.gen(function* () {
    const router = yield* HttpRouter.HttpRouter
    const table = yield* RouteTable
    const wrap = (inner: HttpRouter.HttpRouter, prefix: string): HttpRouter.HttpRouter => ({
      ...inner,
      prefixed: (more) => wrap(inner.prefixed(more), `${prefix}${more}`),
      add: (method, path, handler, options) => {
        table.push({ method, path: `${prefix}${path}`, caller: callerOf(`${prefix}${path}`) })
        return inner.add(method, path, handler, options)
      },
      addAll: (routes) => {
        for (const route of routes) {
          const path = `${prefix}${route.path}`
          table.push({ method: route.method, path, caller: callerOf(path) })
        }
        return inner.addAll(routes)
      },
    })
    return wrap(router, "")
  }),
)

export const routes = Layer.mergeAll(
  mcpRoutes,
  hookRoutes,
  httpUserRoutes,
  rpcRoutes,
  exchangeRoute,
  webRoutes,
  guard,
).pipe(Layer.provide(recording), Layer.provideMerge(Layer.sync(RouteTable, () => [])))
