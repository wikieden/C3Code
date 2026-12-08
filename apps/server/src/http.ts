/**
 * The server's HTTP routes. Agents use /mcp with their launch's credential; the user uses
 * /rpc (WebSocket) or /user with a session from /auth/session. `guard` runs before any of
 * them. Every route is registered through `RouteTable`, so the security test lists them
 * from the server itself and a new route is checked without changing the test.
 */
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as HttpRouter from "effect/http/HttpRouter"
import * as Layer from "effect/Layer"
import { exchangeRoute, guard } from "./security/Security.ts"
import { mcpRoutes } from "./transport/mcp.ts"
import { httpUserRoutes, rpcRoutes } from "./transport/user.ts"
import { webRoutes } from "./transport/web.ts"

export { CurrentAgent, McpConnections, type ToolCall } from "./transport/mcp.ts"
export { Changes, Providers, Recheck } from "./transport/user.ts"
export { DEFAULT_WEB_DIR, WebFiles } from "./transport/web.ts"
export { REQUEST_ID_DESCRIPTION } from "@c3code/contracts"

export interface RouteEntry {
  readonly method: string
  readonly path: string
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
        table.push({ method, path: `${prefix}${path}` })
        return inner.add(method, path, handler, options)
      },
      addAll: (routes) => {
        for (const route of routes) table.push({ method: route.method, path: `${prefix}${route.path}` })
        return inner.addAll(routes)
      },
    })
    return wrap(router, "")
  }),
)

export const routes = Layer.mergeAll(mcpRoutes, httpUserRoutes, rpcRoutes, exchangeRoute, webRoutes, guard).pipe(
  Layer.provide(recording),
  Layer.provideMerge(Layer.sync(RouteTable, () => [])),
)
