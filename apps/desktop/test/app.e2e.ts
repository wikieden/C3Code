/**
 * The desktop app itself (Electron, src/main.ts) with a real C3Code server from this checkout
 * and a test config: no agent starts and no model runs. The app reads the real login shell, as
 * it does when opened from the Finder.
 */
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { _electron, type ElectronApplication } from "playwright-core"
import { afterEach, beforeAll, describe, expect, it } from "vitest"
import { plan, task, World } from "../../server/test/harness.ts"
import { openTerminal, startTestPtyd } from "../../server/test/terminalWorld.ts"
import { isUp, readConfig } from "../src/server.ts"

const APP = resolve(import.meta.dirname, "..")
const ROOT = resolve(APP, "../..")
const ELECTRON = join(APP, "node_modules/electron/dist/Electron.app/Contents/MacOS/Electron")
const SHOTS = process.env.C3DESKTOP_SHOTS

const dirs: Array<string> = []
const apps: Array<ElectronApplication> = []
afterEach(async () => {
  for (const app of apps.splice(0)) await app.close().catch(() => {})
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

beforeAll(() => {
  if (!existsSync(ELECTRON)) throw new Error("download Electron first: pnpm --filter @c3code/desktop electron")
  if (!existsSync(join(APP, "dist/main.mjs"))) throw new Error("build first: pnpm --filter @c3code/desktop build")
  if (!existsSync(PACKAGED)) throw new Error("package first: pnpm --filter @c3code/desktop package")
  if (!existsSync(join(ROOT, "apps/web/dist/index.html"))) throw new Error("build the interface first: pnpm build")
})

const freePort = () =>
  new Promise<number>((done) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number }
      server.close(() => done(port))
    })
  })

/** A config like the one `pnpm c3code init` writes, with no agents. */
const testConfig = async () => {
  const dir = mkdtempSync(join(tmpdir(), "c3-desktop-"))
  dirs.push(dir)
  const repo = join(dir, "repo")
  mkdirSync(repo)
  execFileSync("git", ["init", "-q", repo])
  const port = await freePort()
  const path = join(dir, "c3", "config.json")
  mkdirSync(join(dir, "c3"), { mode: 0o700 })
  const config = {
    port,
    dataDir: join(dir, "c3", "data"),
    workRoot: join(dir, "c3", "agents"),
    repo,
    access: "worker-tools",
    providers: {},
  }
  writeFileSync(path, JSON.stringify(config), { mode: 0o600 })
  return { dir, path, port, base: `http://127.0.0.1:${port}`, logPath: join(dir, "c3", "logs", "desktop-server.log") }
}

const PACKAGED = join(APP, "out/C3Code.app/Contents/MacOS/Electron")

const launch = async (configPath: string, packaged = false) => {
  const app = await _electron.launch({
    executablePath: packaged ? PACKAGED : ELECTRON,
    args: packaged ? [] : [APP],
    env: {
      HOME: process.env.HOME ?? "",
      SHELL: process.env.SHELL ?? "/bin/zsh",
      PATH: "/usr/bin:/bin",
      USER: process.env.USER ?? "",
      C3CODE_CONFIG: configPath,
      // Its own data folder: an open C3Code app would otherwise hold the single-instance lock.
      C3CODE_USER_DATA: join(dirname(configPath), "user-data"),
    },
  })
  apps.push(app)
  expect(await app.evaluate(({ app: electronApp }) => electronApp.getPath("userData"))).toBe(
    join(dirname(configPath), "user-data"),
  )
  // A test never opens the user's browser: links the app would hand to it are only noted.
  await app.evaluate(({ shell }) => {
    const opened: Array<string> = []
    Object.assign(globalThis, { openedLinks: opened })
    shell.openExternal = (url) => {
      opened.push(url)
      return Promise.resolve()
    }
  })
  return app
}

/** The links the app handed to the system browser. */
const openedLinks = (app: ElectronApplication) =>
  app.evaluate(() => (globalThis as unknown as { openedLinks: ReadonlyArray<string> }).openedLinks)

const quit = async (app: ElectronApplication) => {
  const closed = new Promise<void>((done) => app.process().once("exit", () => done()))
  await app.evaluate(({ app: electronApp }) => electronApp.quit())
  await closed
  apps.splice(apps.indexOf(app), 1)
}

describe("the desktop app", () => {
  it("starts the server from the checkout, signs its window in, and stops the server on quit", async () => {
    const t = await testConfig()
    const app = await launch(t.path)
    const page = await app.firstWindow()
    await page.waitForURL(`${t.base}/`, { timeout: 150_000 })
    await page.locator('main[aria-busy="false"]').waitFor({ timeout: 30_000 })
    expect(await page.title()).toContain("C3Code")
    // Signed in with a cookie the page cannot read; the credential is not left in the address.
    expect(await page.evaluate(() => document.cookie)).toBe("")
    expect(page.url()).toBe(`${t.base}/`)
    if (SHOTS !== undefined) await page.screenshot({ path: join(SHOTS, "desktop-signed-in.png") })
    const log = readFileSync(t.logPath, "utf8")
    expect(log).toContain("C3Code desktop: starting the server")
    // The checkout's pinned Node (package.json devEngines), not the first one on the PATH.
    const pinned = (
      JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as {
        devEngines: { runtime: { version: string } }
      }
    ).devEngines.runtime.version
    expect(log).toContain(`node v${pinned}`)
    // Another site never opens in the window; the app hands it to the system browser.
    expect(await openedLinks(app)).toEqual([])
    await page.evaluate(() => (location.href = "https://example.com/"))
    await page.waitForTimeout(500)
    expect(page.url()).toBe(`${t.base}/`)
    expect(await openedLinks(app)).toEqual(["https://example.com/"])
    const config = readConfig(t.path)
    if ("problem" in config) throw new Error(config.problem)
    expect(await isUp(config)).toBe(true)
    await quit(app)
    expect(await isUp(config)).toBe(false)
  })

  it("uses a server that is already running, and leaves it running", async () => {
    const t = await testConfig()
    const node = execFileSync("corepack", ["pnpm", "exec", "node", "-p", "process.execPath"], {
      cwd: ROOT,
      encoding: "utf8",
    }).trim()
    const { spawn } = await import("node:child_process")
    const server = spawn(node, [join(ROOT, "apps/server/src/main.ts"), t.path], { stdio: "ignore" })
    try {
      const config = readConfig(t.path)
      if ("problem" in config) throw new Error(config.problem)
      for (let i = 0; i < 80 && !(await isUp(config)); i++) await new Promise((done) => setTimeout(done, 250))
      const app = await launch(t.path)
      const page = await app.firstWindow()
      await page.waitForURL(`${t.base}/`, { timeout: 60_000 })
      await quit(app)
      expect(await isUp(config)).toBe(true)
      expect(existsSync(t.logPath)).toBe(false)
    } finally {
      server.kill("SIGTERM")
    }
  })

  it("O2: with the cursor in a terminal, Cmd+Q is the app's and not the program's", async () => {
    const w = new World({ plan: plan([task("api")]), behavior: { api: { hang: true } }, lifetimeMs: 120_000 })
    let ptyd: Awaited<ReturnType<typeof startTestPtyd>> | null = null
    try {
      await w.start({ webDir: join(ROOT, "apps/web/dist") })
      await w.begin()
      const team = await w.untilTeam("the worker to run", (t) =>
        Object.values(t.agents).some((a) => a.role === "worker" && a.process === "running"),
      )
      const worker = Object.values(team.agents).find((a) => a.role === "worker")!
      ptyd = await startTestPtyd(w)
      await openTerminal(w, ptyd, worker.id, "/bin/cat", ["-v"])
      const app = await launch(join(w.dir, "config.json"))
      const page = await app.firstWindow()
      await page.waitForURL(w.url("/"), { timeout: 60_000 })
      await page.locator("nav").getByRole("button", { name: "build the thing" }).click()
      await page
        .locator(".strip")
        .getByRole("button", { name: /goal of api/ })
        .click()
      await page.getByRole("tab", { name: "终端" }).click()
      await page.locator("[data-terminal=live]").waitFor()
      await page.getByRole("textbox", { name: "终端输入" }).focus()
      // macOS runs a menu shortcut only when the page leaves the key alone. A test cannot press
      // the system's own keys, so it checks both halves: the key is left alone, and the menu has it.
      await page.evaluate(() => {
        const seen: Array<string> = []
        ;(window as { c3keys?: Array<string> }).c3keys = seen
        addEventListener("keydown", (e) => setTimeout(() => seen.push(`${e.key}:${e.defaultPrevented}`)), true)
      })
      await page.keyboard.press("Meta+q")
      await page.keyboard.press("Meta+w")
      await page.keyboard.type("ab")
      await page.keyboard.press("Enter")
      await page.locator(".term .xterm-rows", { hasText: "ab" }).waitFor()
      const keys = await page.evaluate(() => (window as { c3keys?: Array<string> }).c3keys)
      expect(keys).toContain("q:false")
      expect(keys).toContain("w:false")
      expect((await page.locator(".term .xterm-rows").innerText()).replace(/\s+/g, " ").trim()).toBe("ab ab")
      const roles = await app.evaluate(({ Menu }) =>
        Menu.getApplicationMenu()!.items.flatMap((i) => i.submenu?.items.map((s) => s.role?.toLowerCase()) ?? []),
      )
      expect(roles).toContain("quit")
      if (SHOTS !== undefined) await page.screenshot({ path: join(SHOTS, "desktop-terminal.png") })
      await quit(app)
      // The terminal is ptyd's: quitting the app ends neither it nor the server it did not start.
      expect((await ptyd.client.list()).map((t) => [t.terminalId, t.state])).toEqual([[worker.launchId, "running"]])
    } finally {
      await ptyd?.stop()
      await w.cleanup()
    }
  })

  it("says how to create the configuration when there is none", async () => {
    const dir = mkdtempSync(join(tmpdir(), "c3-desktop-"))
    dirs.push(dir)
    const app = await launch(join(dir, "missing", "config.json"))
    const page = await app.firstWindow()
    await page.getByText("C3Code 还没有配置").waitFor({ timeout: 30_000 })
    expect(await page.getByText("corepack pnpm c3code init").count()).toBe(1)
    if (SHOTS !== undefined) await page.screenshot({ path: join(SHOTS, "desktop-no-config.png") })
    await quit(app)
  })

  it("the packaged C3Code.app: named C3Code, runs this checkout's server, and stops it on quit", async () => {
    const info = execFileSync(
      "/usr/bin/plutil",
      ["-convert", "json", "-o", "-", join(APP, "out/C3Code.app/Contents/Info.plist")],
      { encoding: "utf8" },
    )
    expect(JSON.parse(info)).toMatchObject({ CFBundleName: "C3Code", CFBundleDisplayName: "C3Code" })
    expect(JSON.parse(readFileSync(join(APP, "out/C3Code.app/Contents/Resources/app/desktop.json"), "utf8"))).toEqual({
      root: ROOT,
    })
    execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", join(APP, "out/C3Code.app")])
    const t = await testConfig()
    const app = await launch(t.path, true)
    expect(await app.evaluate(({ app: electronApp }) => electronApp.getName())).toBe("C3Code")
    const page = await app.firstWindow()
    await page.waitForURL(`${t.base}/`, { timeout: 150_000 })
    await page.locator('main[aria-busy="false"]').waitFor({ timeout: 30_000 })
    const config = readConfig(t.path)
    if ("problem" in config) throw new Error(config.problem)
    await quit(app)
    expect(await isUp(config)).toBe(false)
  })
})
