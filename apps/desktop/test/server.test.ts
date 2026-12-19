/**
 * The desktop app's parts that need no Electron: the config, the login shell's output, the
 * server's lifecycle (with a stand-in server), and the rules for what the window may show.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { LAUNCH_PATH as SERVER_LAUNCH_PATH } from "../../server/src/transport/Security.ts"
import { LAUNCH_CREDENTIAL_FILE as SERVER_CREDENTIAL_FILE } from "../../server/src/infra/security/files.ts"
import { defaultPtydSocket } from "../../server/src/infra/ptyd/host.ts"
import { isExternalLink, isOwnPage, QUIT, quitQuestion, statusPage } from "../src/pages.ts"
import {
  type DesktopConfig,
  findOwnServer,
  LAUNCH_CREDENTIAL_FILE,
  LAUNCH_PATH,
  launchUrl,
  logTail,
  parseLoginShell,
  readConfig,
  recordPath,
  removeRecord,
  runningAgents,
  saveRecord,
  startServer,
  stopServer,
  waitUntilUp,
} from "../src/server.ts"

const at = (port: number, dataDir: string): DesktopConfig => ({
  port,
  dataDir,
  ptydSocket: defaultPtydSocket(dataDir),
})

const dirs: Array<string> = []
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), "c3-desktop-unit-"))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("desktop: the config and the server's paths", () => {
  it("uses the server's own launch path and credential file", () => {
    expect(LAUNCH_PATH).toBe(SERVER_LAUNCH_PATH)
    expect(LAUNCH_CREDENTIAL_FILE).toBe(SERVER_CREDENTIAL_FILE)
  })

  it("reads the port and data folder, and says what is wrong otherwise", () => {
    const dir = temp()
    const path = join(dir, "config.json")
    expect(readConfig(path)).toEqual({ problem: `${path} 不存在。` })
    writeFileSync(path, "{")
    expect(readConfig(path)).toEqual({ problem: `${path} 不是有效的 JSON。` })
    writeFileSync(path, JSON.stringify({ port: "5420", dataDir: "/d" }))
    expect(readConfig(path)).toHaveProperty("problem")
    writeFileSync(path, JSON.stringify({ port: 5420, dataDir: "/d", providers: {} }))
    expect(readConfig(path)).toEqual({ port: 5420, dataDir: "/d", ptydSocket: defaultPtydSocket("/d") })
    writeFileSync(path, JSON.stringify({ port: 5420, dataDir: "/d", ptydSocket: "/s" }))
    expect(readConfig(path)).toHaveProperty("ptydSocket", "/s")
  })

  it("signs in with the current launch credential, only on 127.0.0.1", () => {
    const dataDir = temp()
    expect(launchUrl(at(5420, dataDir))).toBeNull()
    writeFileSync(join(dataDir, LAUNCH_CREDENTIAL_FILE), "abc123\n")
    expect(launchUrl(at(5420, dataDir))).toBe("http://127.0.0.1:5420/auth/launch#abc123")
  })
})

describe("desktop: the login shell", () => {
  it("takes the environment and the checkout's Node from between the markers", () => {
    const out =
      "Welcome! (printed by .zshrc)\n" +
      "\0C3DESKTOP-ENV\0" +
      "PATH=/opt/bin:/usr/bin\0ANTHROPIC_API_KEY=sk-ant-not-real\0EQ=a=b\0C3DESKTOP_ROOT=/c3\0" +
      "\0C3DESKTOP-NODE\0" +
      "corepack notice\n/c3/node_modules/.pnpm/node@runtime+26.13.1/node_modules/node/bin/node\n" +
      "\0C3DESKTOP-END\0"
    expect(parseLoginShell(out)).toEqual({
      env: { PATH: "/opt/bin:/usr/bin", ANTHROPIC_API_KEY: "sk-ant-not-real", EQ: "a=b" },
      node: "/c3/node_modules/.pnpm/node@runtime+26.13.1/node_modules/node/bin/node",
    })
  })

  it("has no Node when pnpm printed none, and nothing at all without the markers", () => {
    expect(parseLoginShell("\0C3DESKTOP-ENV\0A=1\0\0C3DESKTOP-NODE\0ERR_PNPM\n\0C3DESKTOP-END\0")).toEqual({
      env: { A: "1" },
      node: null,
    })
    expect(parseLoginShell("zsh: command not found")).toBeNull()
  })
})

/** A stand-in server script and its config, in a new folder. */
const setup = (source: string, port: number) => {
  const dir = temp()
  const main = join(dir, "main.mjs")
  writeFileSync(main, source)
  const configPath = join(dir, "config.json")
  writeFileSync(configPath, JSON.stringify({ port, dataDir: dir }))
  return { dir, main, configPath, logPath: join(dir, "logs", "server.log") }
}

/** Stands in for C3Code's server: answers the launch path, and stops on SIGTERM after a moment. */
const FAKE = `
  import { createServer } from "node:http"
  const port = Number(JSON.parse(await import("node:fs").then((fs) => fs.readFileSync(process.argv[2], "utf8"))).port)
  const server = createServer((req, res) => res.writeHead(req.url === "/auth/launch" ? 200 : 404).end()).listen(port, "127.0.0.1")
  console.log("fake server up")
  process.on("SIGTERM", () => { console.log("stopping agents"); setTimeout(() => server.close(() => process.exit(0)), 200) })
`

describe("desktop: the server's lifecycle", () => {
  const IGNORES_TERM = `process.on("SIGTERM", () => {}); setInterval(() => {}, 1000)`

  it("starts the server with its output in a log only this user can read, waits, and stops it", async () => {
    const port = 31_000 + Math.floor(Math.random() * 2000)
    const s = setup(FAKE, port)
    const started = startServer({ root: s.dir, node: process.execPath, env: { PATH: "/usr/bin:/bin" }, ...s })
    expect(await waitUntilUp(at(port, s.dir), started, 10_000)).toBe(true)
    await stopServer(started, 5_000)
    expect(started.exited()).toEqual({ code: 0, signal: null })
    const log = readFileSync(s.logPath, "utf8")
    expect(log).toContain("C3Code desktop: starting the server")
    expect(log).toContain("stopping agents")
    expect(logTail(s.logPath, 1)).toBe("")
    expect(statSync(s.logPath).mode & 0o777).toBe(0o600)
  })

  it("kills a server that does not stop in time", async () => {
    const s = setup(IGNORES_TERM, 1)
    const started = startServer({ root: s.dir, node: process.execPath, env: { PATH: "/usr/bin:/bin" }, ...s })
    await new Promise((done) => setTimeout(done, 300))
    await stopServer(started, 300)
    expect(started.exited()?.signal).toBe("SIGKILL")
  })

  it("stops waiting when the server exits", async () => {
    const s = setup("process.exit(3)", 1)
    const started = startServer({ root: s.dir, node: process.execPath, env: { PATH: "/usr/bin:/bin" }, ...s })
    expect(await waitUntilUp(at(1, s.dir), started, 10_000)).toBe(false)
    expect(started.exited()).toEqual({ code: 3, signal: null })
  })
})

describe("O7: a server that goes on without the app", () => {
  it("is known again by its process, stopped as its own, and forgotten", async () => {
    const port = 33_000 + Math.floor(Math.random() * 2000)
    const s = setup(FAKE, port)
    const started = startServer({ root: s.dir, node: process.execPath, env: { PATH: "/usr/bin:/bin" }, ...s })
    const config = at(port, s.dir)
    expect(await waitUntilUp(config, started, 10_000)).toBe(true)
    await saveRecord(s.configPath, config, started)
    expect(statSync(recordPath(s.configPath)).mode & 0o777).toBe(0o600)
    // The config changed meanwhile: the running server is still found, where it is.
    writeFileSync(s.configPath, JSON.stringify({ port: 1, dataDir: "/elsewhere" }))
    const found = await findOwnServer(s.configPath)
    expect(found).toMatchObject({ config, started: { pid: started.pid, node: process.execPath, root: s.dir } })
    expect(await waitUntilUp(found!.config, found!.started, 10_000)).toBe(true)
    expect(found!.started.exited()).toBeNull()
    await stopServer(found!.started, 5_000)
    expect(found!.started.exited()).toEqual({ code: null, signal: null })
    expect(await findOwnServer(s.configPath)).toBeNull()
    removeRecord(s.configPath)
    expect(existsSync(recordPath(s.configPath))).toBe(false)
  })

  it("is not another process with the same pid, nor anything a broken record names", async () => {
    const s = setup("", 1)
    const record = {
      pid: process.pid,
      startTime: "Mon Jan 1 00:00:00 2024",
      node: "/n",
      root: "/r",
      config: at(5420, "/d"),
    }
    for (const text of [JSON.stringify(record), JSON.stringify({ ...record, pid: 0 }), "{", "null", "{}"]) {
      writeFileSync(recordPath(s.configPath), text)
      expect(await findOwnServer(s.configPath)).toBeNull()
    }
  })

  it("does not know how many agents run when the server gives no answer", async () => {
    const s = setup("", 1)
    expect(await runningAgents(at(1, s.dir))).toBeNull()
    writeFileSync(join(s.dir, LAUNCH_CREDENTIAL_FILE), "abc")
    const silent = createServer(() => {}).listen(0, "127.0.0.1")
    await new Promise((done) => silent.once("listening", done))
    const { port } = silent.address() as { port: number }
    const begin = Date.now()
    expect(await runningAgents(at(port, s.dir), 300)).toBeNull()
    expect(Date.now() - begin).toBeLessThan(2_000)
    silent.close()
  })

  it("asks with how many run and where, and offers to go on first", () => {
    const both = quitQuestion({ chat: 2, terminal: 1 })
    expect(both.message).toContain("还有 3 个 agent 在运行")
    expect(both.detail).toContain("2 个在对话里，1 个在终端里")
    expect(quitQuestion({ chat: 0, terminal: 1 }).detail).not.toContain("在对话里")
    expect(quitQuestion(null).message).toContain("没有回答")
    expect([both.buttons[QUIT.goOn], both.buttons[QUIT.stop], both.buttons[QUIT.cancel]]).toEqual([
      "让它们继续",
      "停止它们",
      "取消",
    ])
  })

  it("reads only the end of a large log", () => {
    const path = join(temp(), "big.log")
    writeFileSync(path, `${"x".repeat(5_000_000)}\n第一行\n第二行\n`)
    expect(logTail(path, 3)).toBe("第一行\n第二行\n")
    expect(logTail(path, 30).length).toBeLessThanOrEqual(20_000)
  })
})

describe("desktop: what the window may show", () => {
  it("shows only C3Code's own origin; only http and https go to the browser", () => {
    const base = "http://127.0.0.1:5420"
    expect(isOwnPage("http://127.0.0.1:5420/teams/1", base)).toBe(true)
    expect(isOwnPage("http://localhost:5420/", base)).toBe(false)
    expect(isOwnPage("http://127.0.0.1:5421/", base)).toBe(false)
    expect(isOwnPage("not a url", base)).toBe(false)
    expect(isExternalLink("https://example.com/")).toBe(true)
    expect(isExternalLink("file:///etc/passwd")).toBe(false)
    expect(isExternalLink("javascript:alert(1)")).toBe(false)
  })

  it("escapes what it shows, and runs no script", () => {
    const url = statusPage({ title: "<script>alert(1)</script>", lines: ["a & b"], detail: "</pre><img>" })
    const html = decodeURIComponent(url.slice("data:text/html;charset=utf-8,".length))
    expect(html).not.toContain("<script>alert")
    expect(html).toContain("&lt;script&gt;")
    expect(html).toContain("a &amp; b")
    expect(html).toContain("&lt;/pre&gt;&lt;img&gt;")
    expect(html).toContain("default-src 'none'")
  })
})
