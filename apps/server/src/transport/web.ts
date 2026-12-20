/**
 * M7 plan 3.1: how a browser opens the interface.
 *
 *   - `pnpm c3code open` opens /auth/launch#<launch credential>. The part after `#` is never
 *     sent to the server, so it is in no request line or log.
 *   - /auth/launch is a fixed page with no data, and /auth/launch.js its only script. The
 *     script first removes the credential from the address bar and history, then exchanges
 *     it at POST /auth/session for the HttpOnly, SameSite=Strict cookie, then goes to /.
 *     Neither needs a session; `guard` still checks Host and Origin.
 *   - The built interface (apps/web/dist) is served at / and /assets/, behind `guard` like
 *     every other route: no session, no files.
 *   - Every response here carries a Content-Security-Policy: scripts and styles only from
 *     this server, connections only to this server (including its WebSocket).
 */
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as HttpRouter from "effect/http/HttpRouter"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Layer from "effect/Layer"
import { existsSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { LAUNCH_PATH, LAUNCH_SCRIPT_PATH, Security } from "./Security.ts"

/** Where the built interface is. Null when it has not been built: / then says so. */
export class WebFiles extends Context.Service<WebFiles, { readonly dir: string | null }>()("c3code/WebFiles") {}

/** The default place of the built interface, next to this server in the repository. */
export const DEFAULT_WEB_DIR = resolve(import.meta.dirname, "../../../web/dist")

export const contentSecurityPolicy = (port: number) =>
  [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data:",
    "font-src 'self'",
    `connect-src 'self' ws://127.0.0.1:${port}`,
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; ")

const headers = (port: number, contentType?: string) => ({
  "content-security-policy": contentSecurityPolicy(port),
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "cache-control": "no-store",
  ...(contentType === undefined ? {} : { "content-type": contentType }),
})

const LAUNCH_PAGE = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>C3Code</title>
<script src="${LAUNCH_SCRIPT_PATH}"></script>
</head>
<body>
<main>
<h1>C3Code</h1>
<p id="state" role="status">正在打开……</p>
</main>
</body>
</html>
`

/**
 * The launch script. It runs before the page is drawn, so the credential leaves the
 * address bar and history before anything else happens, even if the exchange then fails.
 */
const LAUNCH_SCRIPT = `"use strict";
(function () {
  var credential = location.hash.slice(1);
  var team = new URLSearchParams(location.search).get("team");
  history.replaceState(null, "", "${LAUNCH_PATH}");
  var say = function (text) {
    var show = function () { document.getElementById("state").textContent = text; };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", show); else show();
  };
  var again = "这个链接已经用过或已过期。请重新运行 pnpm c3code open。";
  if (!/^[A-Za-z0-9_-]{20,}$/.test(credential)) { say(again); return; }
  fetch("/auth/session", { method: "POST", credentials: "same-origin", cache: "no-store", headers: { authorization: "Bearer " + credential } })
    .then(function (response) { if (response.ok) location.replace(team === null ? "/" : "/#team=" + encodeURIComponent(team)); else say(again); })
    .catch(function () { say("连不上 C3Code。请确认它在运行，再运行 pnpm c3code open。"); });
})();
`

const TYPES: Readonly<Record<string, string>> = {
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
}

/** Only plain file names Vite writes into assets/; nothing that could leave the folder. */
const SAFE_ASSET = /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*\.(js|css|svg|png|woff2)$/

export const webRoutes = Layer.mergeAll(
  HttpRouter.add(
    "GET",
    LAUNCH_PATH,
    Effect.map(Security, (security) =>
      HttpServerResponse.text(LAUNCH_PAGE, { headers: headers(security.port, "text/html; charset=utf-8") }),
    ),
  ),
  HttpRouter.add(
    "GET",
    LAUNCH_SCRIPT_PATH,
    Effect.map(Security, (security) =>
      HttpServerResponse.text(LAUNCH_SCRIPT, { headers: headers(security.port, "text/javascript; charset=utf-8") }),
    ),
  ),
  HttpRouter.add(
    "GET",
    "/",
    Effect.gen(function* () {
      const security = yield* Security
      const { dir } = yield* WebFiles
      const index = dir === null ? null : join(dir, "index.html")
      if (index === null || !existsSync(index)) {
        return HttpServerResponse.text("C3Code 的界面还没有构建：运行 pnpm --filter @c3code/web build。\n", {
          status: 503,
          headers: headers(security.port),
        })
      }
      return HttpServerResponse.uint8Array(readFileSync(index), {
        headers: headers(security.port, "text/html; charset=utf-8"),
      })
    }),
  ),
  HttpRouter.add(
    "GET",
    "/assets/:file",
    Effect.gen(function* () {
      const security = yield* Security
      const { dir } = yield* WebFiles
      const { file = "" } = yield* HttpRouter.params
      const type = SAFE_ASSET.exec(file)
      const path = dir === null || type === null ? null : join(dir, "assets", file)
      if (path === null || !existsSync(path)) return HttpServerResponse.empty({ status: 404 })
      return HttpServerResponse.uint8Array(readFileSync(path), {
        headers: { ...headers(security.port, TYPES[`.${type![1]}`]), "cache-control": "no-cache" },
      })
    }),
  ),
)
