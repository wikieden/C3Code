/**
 * M7 plan 3.1: opening the interface in a browser. The launch page and its script need no
 * session; the interface's files do; every response has a Content-Security-Policy; the
 * launch credential is replaced once used or expired.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { request } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { pause, plan, task, World } from "./harness.ts"

let world: World | null = null
const dirs: Array<string> = []
afterEach(async () => {
  await world?.cleanup()
  world = null
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** A stand-in for apps/web/dist. */
const webDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "c3-web-dist-"))
  dirs.push(dir)
  mkdirSync(join(dir, "assets"))
  writeFileSync(join(dir, "index.html"), `<!doctype html><title>C3Code</title><script src="/assets/app-1.js"></script>`)
  writeFileSync(join(dir, "assets", "app-1.js"), "console.log('app')")
  writeFileSync(join(dir, "secret.txt"), "not served")
  return dir
}

/** A raw request, so paths like /assets/../x are sent as written. */
const get = (w: World, path: string, headers: Readonly<Record<string, string>> = {}) =>
  new Promise<{ status: number; headers: Record<string, string | Array<string> | undefined>; body: string }>(
    (done, fail) => {
      const r = request(`http://127.0.0.1:${w.port}${path}`, { headers }, (response) => {
        let body = ""
        response.on("data", (chunk: Buffer) => (body += chunk.toString()))
        response.on("end", () => done({ status: response.statusCode ?? 0, headers: response.headers, body }))
      })
      r.on("error", fail)
      r.end()
    },
  )

/** As a browser does it: with an Origin, getting only the cookie. */
const browserSession = async (w: World, credential: string) => {
  const response = await fetch(w.url("/auth/session"), {
    method: "POST",
    headers: { authorization: `Bearer ${credential}`, origin: `http://127.0.0.1:${w.port}` },
  })
  const cookie = response.headers.get("set-cookie")
  return { status: response.status, cookie: cookie === null ? null : cookie.split(";")[0]! }
}

const start = async (options: { readonly ttlMs?: number } = {}) => {
  const w = (world = new World({ plan: plan([task("api")]) }))
  await w.start({
    webDir: webDir(),
    exchange: false,
    ...(options.ttlMs === undefined ? {} : { launchCredentialTtlMs: options.ttlMs }),
  })
  return w
}

describe("M7 3.1: the launch page", () => {
  it("is a fixed page and script with no data, needing no session, with a CSP", async () => {
    const w = await start()
    const page = await get(w, "/auth/launch")
    expect(page.status).toBe(200)
    expect(page.headers["content-type"]).toContain("text/html")
    expect(page.headers["content-security-policy"]).toContain("script-src 'self'")
    expect(page.headers["content-security-policy"]).toContain(`connect-src 'self' ws://127.0.0.1:${w.port}`)
    expect(page.body).toContain('<script src="/auth/launch.js"></script>')
    expect(page.body).not.toContain("<script>")
    const script = await get(w, "/auth/launch.js")
    expect(script.status).toBe(200)
    expect(script.headers["content-type"]).toContain("text/javascript")
    // It takes the credential out of the address bar and history before anything else.
    expect(script.body.indexOf("history.replaceState")).toBeLessThan(script.body.indexOf("fetch("))
    expect(script.body).toContain("pnpm c3code open")
    // Neither holds the credential.
    for (const r of [page, script]) expect(r.body.includes(w.launchCredential)).toBe(false)
  })
})

describe("M7 3.1: the interface's files", () => {
  it("are served only with a session, with a CSP, and nothing outside assets/", async () => {
    const w = await start()
    const none = await get(w, "/")
    expect(none.status).toBe(401)
    expect(none.body).toContain("pnpm c3code open")
    expect((await get(w, "/assets/app-1.js")).status).toBe(401)

    const { status, cookie } = await browserSession(w, w.launchCredential)
    expect(status).toBe(200)
    const headers = { cookie: cookie! }
    const index = await get(w, "/", headers)
    expect(index.status).toBe(200)
    expect(index.body).toContain("/assets/app-1.js")
    expect(index.headers["content-security-policy"]).toContain("default-src 'none'")
    const asset = await get(w, "/assets/app-1.js", headers)
    expect([asset.status, asset.headers["content-type"]]).toEqual([200, "text/javascript; charset=utf-8"])
    expect(asset.headers["x-content-type-options"]).toBe("nosniff")
    for (const path of [
      "/assets/../secret.txt",
      "/assets/..%2Fsecret.txt",
      "/assets/missing.js",
      "/secret.txt",
      "/index.html",
    ]) {
      const r = await get(w, path, headers)
      expect([path, r.status === 200, r.body.includes("not served")]).toEqual([path, false, false])
    }
    // A page from another origin cannot load them, even with the cookie.
    expect((await get(w, "/", { ...headers, origin: "http://evil.example" })).status).toBe(403)
  })
})

describe("M7 3.1: the launch credential is replaced", () => {
  it("after it is used: the old one fails, the new one in the file works once", async () => {
    const w = await start()
    const first = w.launchCredential
    expect((await browserSession(w, first)).status).toBe(200)
    const second = readFileSync(w.tokenPath, "utf8")
    expect(second).not.toBe(first)
    expect((await browserSession(w, first)).status).toBe(401)
    expect((await browserSession(w, second)).status).toBe(200)
    expect((await browserSession(w, second)).status).toBe(401)
  })

  it("after it expires unused: the file gets a new one", async () => {
    // The server checks every ttl, so the file changes between one and two lifetimes after
    // the start. Wait for that, then use the new one well within its own lifetime (M8: fixed
    // waits failed on a busy machine, once too short for the old and once for the new).
    const w = await start({ ttlMs: 2_000 })
    const first = w.launchCredential
    const deadline = Date.now() + 10_000
    // writeSecretFile removes the old file before writing the new one, so a read can land
    // in between and find no file: treat that as "not replaced yet" and keep waiting.
    const read = () => {
      try {
        return readFileSync(w.tokenPath, "utf8")
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return first
        throw error
      }
    }
    let next = read()
    while (next === first && Date.now() < deadline) {
      await pause(50)
      next = read()
    }
    expect(next).not.toBe(first)
    expect((await browserSession(w, first)).status).toBe(401)
    expect((await browserSession(w, next)).status).toBe(200)
  })
})

describe("M7 3.1: pnpm c3code open", () => {
  it("opens the launch address with the current credential, without printing it", async () => {
    const w = await start()
    const seen = join(w.dir, "browser-argv.json")
    const browser = join(w.dir, "browser.mjs")
    writeFileSync(
      browser,
      `#!${process.execPath}\nimport { writeFileSync } from "node:fs"\nwriteFileSync(${JSON.stringify(seen)}, JSON.stringify(process.argv.slice(2)))\n`,
      { mode: 0o700 },
    )
    const { execFileSync } = await import("node:child_process")
    const out = execFileSync(
      process.execPath,
      [join(import.meta.dirname, "../src/cli.ts"), "open", join(w.dir, "config.json")],
      {
        env: { ...process.env, C3CODE_BROWSER: browser },
        encoding: "utf8",
      },
    )
    expect(out).not.toContain(w.launchCredential)
    let argv: Array<string> = []
    for (let i = 0; i < 200 && argv.length === 0; i++) {
      await pause(50)
      try {
        argv = JSON.parse(readFileSync(seen, "utf8")) as Array<string>
      } catch {}
    }
    expect(argv).toEqual([`http://127.0.0.1:${w.port}/auth/launch#${w.launchCredential}`])
    // What the launch page does with it: the credential, once, for the cookie.
    const credential = new URL(argv[0]!).hash.slice(1)
    expect((await browserSession(w, credential)).status).toBe(200)
  })

  it("says so when the server is not running", async () => {
    const w = await start()
    await w.killServer()
    const { spawnSync } = await import("node:child_process")
    const result = spawnSync(
      process.execPath,
      [join(import.meta.dirname, "../src/cli.ts"), "open", join(w.dir, "config.json")],
      {
        env: { ...process.env, C3CODE_BROWSER: "/usr/bin/false" },
        encoding: "utf8",
      },
    )
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("is not running")
  })
})
