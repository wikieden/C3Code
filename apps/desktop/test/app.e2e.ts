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
import { listProcesses } from "../../server/src/infra/processes.ts"
import { setup } from "../../server/test/hookWorld.ts"
import { openTerminal, ptydSocket, startTestPtyd } from "../../server/test/terminalWorld.ts"
import { findPtyd } from "../../ptyd/src/client.ts"
import { QUIT } from "../src/pages.ts"
import { isUp, readConfig, recordPath } from "../src/server.ts"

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
  // The system's question box cannot be clicked from a test: what it asks is noted, and answered.
  await app.evaluate(({ dialog }) => {
    const asked: Array<string> = []
    const box = { asked, answer: -1 }
    Object.assign(globalThis, { box })
    dialog.showMessageBox = ((...args: ReadonlyArray<{ readonly message?: string }>) => {
      asked.push(args.at(-1)?.message ?? "")
      return Promise.resolve({ response: box.answer, checkboxChecked: false })
    }) as unknown as typeof dialog.showMessageBox
  })
  return app
}

type Box = { readonly asked: ReadonlyArray<string>; answer: number }
/** What the app asked the user until now. */
const asked = (app: ElectronApplication) =>
  app.evaluate(() => (globalThis as unknown as { readonly box: Box }).box.asked)
/** How its next questions are answered. */
const willAnswer = (app: ElectronApplication, answer: number) =>
  app.evaluate((_, n) => void ((globalThis as unknown as { readonly box: Box }).box.answer = n), answer)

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
    // Only the real agents are listed; the simulated ones are for tests.
    expect(await page.locator(".avail").first().locator("li > span:first-child").allTextContents()).toEqual([
      "Claude",
      "Codex",
      "DeepSeek Harness",
    ])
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
    expect(existsSync(recordPath(t.path))).toBe(true)
    // No agent runs, so nothing is asked: a question would be answered with no button.
    await quit(app)
    expect(await isUp(config)).toBe(false)
    expect(existsSync(recordPath(t.path))).toBe(false)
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

/**
 * O7: a team whose lead works in chat and whose worker works in a terminal, run by the app's own
 * server. The fake CLI and the hook use temporary settings folders.
 */
const withAgents = async (packaged: boolean) => {
  const t = await setup("claude")
  await t.w.killServer()
  const path = join(t.w.dir, "config.json")
  const config = JSON.parse(readFileSync(path, "utf8")) as { webDir?: string; providerEnv: Record<string, object> }
  config.webDir = join(ROOT, "apps/web/dist")
  for (const name of ["claude", "codex"]) config.providerEnv[name] = { ...config.providerEnv[name], ...t.server.env }
  writeFileSync(path, JSON.stringify(config))
  const at = readConfig(path)
  if ("problem" in at) throw new Error(at.problem)
  const app = await launch(path, packaged)
  const page = await app.firstWindow()
  await page.waitForURL(t.w.url("/"), { timeout: 150_000 })
  const signIn = async () => (t.w.userToken = await t.w.exchange(readFileSync(t.w.tokenPath, "utf8")))
  await signIn()
  await t.w.begin()
  await t.w.untilTeam("the worker to work", (x) => x.agents["w-api"]?.activity?.state === "working")
  const serverPid = (JSON.parse(readFileSync(recordPath(path), "utf8")) as { readonly pid: number }).pid
  const launches = Object.values((await t.w.team()).agents).map((a) => a.launchId)
  const programs = async () => (await listProcesses())!.filter((p) => p.marker !== null && launches.includes(p.marker))
  const end = async () => {
    try {
      process.kill(serverPid, "SIGCONT")
      process.kill(serverPid, "SIGKILL")
    } catch {
      // Stopped by the app, as it should be.
    }
  }
  return { t, path, at, app, page, serverPid, programs, signIn, end }
}

const openWorkersTerminal = async (page: Awaited<ReturnType<ElectronApplication["firstWindow"]>>) => {
  await page.locator("nav").getByRole("button", { name: "build the thing" }).click()
  await page
    .locator(".strip")
    .getByRole("button", { name: /goal of api/ })
    .click()
  await page.getByRole("tab", { name: "终端" }).click()
  await page.locator("[data-terminal=live]").waitFor()
}

/** How long it took, in milliseconds. */
const timed = async (what: () => Promise<unknown>) => {
  const begin = Date.now()
  await what()
  return Date.now() - begin
}

describe("O7: quitting while agents run", () => {
  it("the packaged app: they go on without it, it finds them again, and stops them when asked to", async () => {
    const a = await withAgents(true)
    const { t } = a
    try {
      const before = await a.programs()
      expect(before.length).toBeGreaterThanOrEqual(2)

      // Cancelled: the app stays, and so does everything else.
      await willAnswer(a.app, QUIT.cancel)
      await a.app.evaluate(({ app: electronApp }) => electronApp.quit())
      await expect.poll(() => asked(a.app), { timeout: 10_000 }).toHaveLength(1)
      expect((await asked(a.app))[0]).toContain("还有 2 个 agent 在运行")
      await a.page.waitForTimeout(500)
      expect(await isUp(a.at)).toBe(true)

      await willAnswer(a.app, QUIT.goOn)
      await quit(a.app)
      expect(await isUp(a.at)).toBe(true)
      expect((await a.programs()).map((p) => p.pid).toSorted()).toEqual(before.map((p) => p.pid).toSorted())
      // The team really goes on: the worker hands in its result and gets a message while no app runs.
      await t.submit()
      await t.hook("Stop")
      await t.say("still there?")
      await t.w.until("C3Code to type in the terminal", () => t.input().includes("1 new message from C3Code (user)"))

      const again = await launch(a.path, true)
      const page = await again.firstWindow()
      await page.waitForURL(t.w.url("/"), { timeout: 60_000 })
      await openWorkersTerminal(page)
      await page.getByRole("textbox", { name: "终端输入" }).focus()
      await page.keyboard.type("typed after reopening")
      await t.w.until("the typing in the same program", () => t.input().includes("typed after reopening"))
      expect(t.cli().filter((e) => e.event === "start")).toHaveLength(1)
      if (SHOTS !== undefined) await page.screenshot({ path: join(SHOTS, "desktop-reopened.png") })

      await willAnswer(again, QUIT.stop)
      await quit(again)
      expect(await isUp(a.at)).toBe(false)
      expect(await a.programs()).toEqual([])
      expect(await findPtyd(ptydSocket(t.w))).toBeNull()
      expect(existsSync(recordPath(a.path))).toBe(false)
      const log = readFileSync(join(dirname(a.path), "logs", "desktop-server.log"), "utf8")
      expect(log.split("starting the server").length - 1).toBe(1)
    } finally {
      await a.end()
    }
  })

  it("the window answers while the server is busy, and the app can still quit and come back", async () => {
    const a = await withAgents(false)
    const { t } = a
    try {
      await openWorkersTerminal(a.page)
      // Stopped by the system, the server is as busy as it can be: it answers nothing.
      process.kill(a.serverPid, "SIGSTOP")
      const slowest = async () => {
        let most = 0
        for (let i = 0; i < 10; i++) {
          most = Math.max(most, await timed(() => a.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows())))
          most = Math.max(most, await timed(() => a.page.getByRole("tab").first().click()))
          most = Math.max(most, await timed(() => a.page.getByRole("tab", { name: "终端" }).click()))
        }
        return most
      }
      expect(await slowest()).toBeLessThan(1_000)

      // It cannot say what runs, so the user is asked; meanwhile the window still answers.
      await willAnswer(a.app, QUIT.cancel)
      await a.app.evaluate(({ app: electronApp }) => electronApp.quit())
      expect(await slowest()).toBeLessThan(1_000)
      await expect.poll(() => asked(a.app), { timeout: 10_000 }).toHaveLength(1)
      expect((await asked(a.app))[0]).toContain("没有回答")
      await willAnswer(a.app, QUIT.goOn)
      await quit(a.app)

      // Opened while its server is still busy: it waits for that one, and starts no other.
      const again = await launch(a.path)
      const page = await again.firstWindow()
      await page.getByText("正在连接仍在后台运行的 server").waitFor({ timeout: 30_000 })
      await page.waitForTimeout(3_000)
      process.kill(a.serverPid, "SIGCONT")
      await page.waitForURL(t.w.url("/"), { timeout: 30_000 })
      expect((await a.programs()).length).toBeGreaterThanOrEqual(2)
      await willAnswer(again, QUIT.stop)
      await quit(again)
      expect(await a.programs()).toEqual([])
    } finally {
      await a.end()
    }
  })

  it("its server is gone: the terminals it left are asked about, and can be stopped", async () => {
    const a = await withAgents(false)
    try {
      process.kill(a.serverPid, "SIGKILL")
      await a.page.getByText("C3Code 的 server 已停止").waitFor({ timeout: 15_000 })
      await willAnswer(a.app, QUIT.stop)
      await quit(a.app)
      expect(await a.programs()).toEqual([])
      expect(await findPtyd(ptydSocket(a.t.w))).toBeNull()
    } finally {
      await a.end()
    }
  })
})
