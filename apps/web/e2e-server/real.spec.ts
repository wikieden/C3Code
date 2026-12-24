/**
 * The built interface on a real C3Code server (M7 steps 8 and 10, criteria 1, 9 and the
 * "等 M6" column): simulated agents (no model, nothing paid for) and a real temporary Git
 * repository. With the keyboard only: the goal, the plan after the repository check, the
 * approvals, a merge conflict the worker resolves, the merged changes, and a new branch.
 * Then the launch link's rules: no credential left in the address, history or storage; a
 * used link fails with the words to run `pnpm c3code open` again; after a server restart
 * the page says the session ended and stops trying.
 */
import { expect, test, type Page } from "@playwright/test"
import { existsSync, rmSync } from "node:fs"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { join, resolve } from "node:path"
import { World } from "../../server/test/harness.ts"
import { gitIn, gitTask, makeRepo, writes } from "../../server/test/m6World.ts"
import { errorsOf, expectNoPointer, focused, tabTo } from "../e2e/helpers.ts"

const DIST = resolve(import.meta.dirname, "../dist")

const visible = async (page: Page) =>
  expect(await page.evaluate(() => document.activeElement?.matches(":focus-visible") ?? false)).toBe(true)
const go = async (page: Page, name: string | RegExp, opts?: { back?: boolean }) => {
  await tabTo(page, name, { limit: 120, ...opts })
  await visible(page)
}

let world: World | null = null
const dirs: Array<string> = []
test.afterEach(async () => {
  await world?.cleanup()
  world = null
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

test.beforeAll(() => {
  if (!existsSync(join(DIST, "index.html")))
    throw new Error("build the interface first: pnpm --filter @c3code/web build")
})

/** Approves, with the keyboard, every request that waits, until `done` shows. */
const approveUntil = async (page: Page, done: () => Promise<boolean>) => {
  for (let i = 0; i < 40 && !(await done()); i++) {
    const heading = page.locator("#tray-heading")
    if ((await heading.count()) > 0 && /请求/.test((await heading.textContent()) ?? "")) {
      // The same agent may ask twice in a row with the same heading, so wait on the item.
      const id = await page.locator("#tray [data-id]").first().getAttribute("data-id")
      await go(page, "批准一次")
      await page.keyboard.press("Enter")
      await expect(page.locator(`#tray [data-id="${id}"]`)).toHaveCount(0, { timeout: 15_000 })
    } else await page.waitForTimeout(250)
  }
}

test("the real server: from a goal to a saved branch through a conflict, keyboard only", async ({ page }) => {
  test.setTimeout(240_000)
  const errors = errorsOf(page)
  const repo = makeRepo(dirs)
  world = new World({
    plan: { tasks: [gitTask("api", "sim-b", ["src"]), gitTask("web", "sim-b", ["src"])], reviewer: "sim-a" },
    behavior: {
      lead: { proposeResolution: "两边的改动都保留。" },
      api: { ...writes({ "src/shared.txt": "one\nAPI\nthree\n", "src/api/limit.txt": "new\n" }), rework: [] },
      web: { ...writes({ "src/shared.txt": "one\nWEB\nthree\n" }), rework: [] },
    },
    lifetimeMs: 240_000,
  })
  await world.start({ access: "worker-tools", repo, webDir: DIST, exchange: false })
  const base = `http://127.0.0.1:${world.port}`
  const credential = world.launchCredential.trim()

  // The launch link, as `pnpm c3code open` opens it.
  await page.addInitScript(() => {
    ;(window as { c3pointer?: number }).c3pointer = 0
    addEventListener("pointerdown", (e) => e.isTrusted && ((window as { c3pointer?: number }).c3pointer! += 1), true)
  })
  await page.goto(`${base}/auth/launch#${credential}`)
  await page.waitForURL(`${base}/`)
  await expect(page.locator("main")).toHaveAttribute("aria-busy", "false")
  const traces = await page.evaluate(() => ({
    href: location.href,
    storage: JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }),
    cookie: document.cookie,
  }))
  expect(traces.href).toBe(`${base}/`)
  expect(traces.storage).not.toContain(credential)
  // The session cookie is HttpOnly: the page cannot read it.
  expect(traces.cookie).toBe("")
  await page.goBack()
  expect(page.url()).not.toContain(credential)
  await page.goto(`${base}/`)
  await expect(page.locator("main")).toHaveAttribute("aria-busy", "false")

  // The goal, with the keyboard.
  await go(page, "直接做")
  await page.keyboard.press("ArrowRight")
  expect(await focused(page)).toBe("团队")
  await go(page, "输入目标…")
  await page.keyboard.type("把两个模块的改动合在一起。")
  await page.keyboard.press("Enter")
  await expect(page.getByRole("heading", { name: /确认计划 · 第 1 版/ })).toBeVisible({ timeout: 30_000 })
  // The repository is checked before the plan can be approved.
  await expect(page.locator("[data-plan] .note[role=status]")).toHaveCount(0, { timeout: 30_000 })
  // Both tasks change `src`, so the check warns that their scopes overlap. Approving first
  // says what is missing and puts focus on the warning's checkbox.
  await expect(page.locator("[data-warning=overlapping-scopes]")).toContainText("api and web")
  await go(page, "确认计划并开始")
  await page.keyboard.press("Enter")
  await expect(page.locator("[data-plan]").getByRole("alert")).toHaveText("还有仓库的提醒没有勾选。")
  expect(await focused(page)).toBe("我知道了")
  await page.keyboard.press("Space")
  await go(page, "确认计划并开始")
  await page.keyboard.press("Enter")
  await expect(page.locator("[data-record=plan]")).toContainText("确认了第 1 版计划")

  // The workers ask before each file; the merge then finds the conflict and the lead proposes.
  const conflictReady = async () =>
    (
      await page
        .locator("#tray-heading")
        .textContent()
        .catch(() => "")
    )?.includes("有冲突") === true && (await page.locator("#tray").getByText("两边的改动都保留。").count()) > 0
  await approveUntil(page, conflictReady)
  await expect(page.locator("#tray")).toContainText("两边的改动都保留。", { timeout: 60_000 })
  await go(page, "查看冲突对比")
  await page.keyboard.press("Enter")
  await expect(page.locator("aside.panel")).toContainText("src/shared.txt")
  await expect(page.locator("aside.panel")).toContainText("one\ntwo\nthree")
  await page.keyboard.press("Escape")
  expect(await focused(page)).toBe("查看冲突对比")
  await go(page, "让执行 agent 按方案解决")
  await page.keyboard.press("Enter")

  // The rework asks again before it writes; then the merge, the review, and the save card.
  const ready = async () => (await page.locator("[data-finish=ready]").count()) > 0
  await approveUntil(page, ready)
  await expect(page.locator("[data-finish=ready]")).toBeVisible({ timeout: 90_000 })
  await expect(page.getByText("审阅意见")).toBeVisible()

  await go(page, "合并后的改动")
  await page.keyboard.press("Enter")
  await expect(page.locator("aside.panel")).toContainText("src/shared.txt", { timeout: 15_000 })
  await expect(page.locator("aside.panel")).toContainText("src/api/limit.txt")
  await page.keyboard.press("Escape")
  if ((await page.getByRole("checkbox", { name: "我看过这些新增的文件" }).count()) > 0) {
    await go(page, "我看过这些新增的文件")
    await page.keyboard.press("Space")
  }
  await go(page, "新分支名")
  await page.keyboard.type("c3code/web-e2e")
  await go(page, "保存到新分支")
  await page.keyboard.press("Enter")
  await expect(page.locator("[data-saved='c3code/web-e2e']")).toContainText("没有推送", { timeout: 30_000 })
  // The branch holds both tasks' work and the agreed resolution. (With exchange off there is
  // no user token to read the team with, so the repository is the check.)
  expect(gitIn(repo, "show", "refs/heads/c3code/web-e2e:src/api/limit.txt")).not.toBe("")
  expect(gitIn(repo, "log", "-1", "--format=%s", "refs/heads/c3code/web-e2e")).not.toBe("")
  // The user's own branch did not move.
  expect(gitIn(repo, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main")
  await expectNoPointer(page)

  // A used launch link fails, and says what to do.
  await page.goto(`${base}/auth/launch#${credential}`)
  await expect(page.locator("#state")).toHaveText("这个链接已经用过或已过期。请重新运行 pnpm c3code open。")
  expect(page.url()).toBe(`${base}/auth/launch`)

  // After a restart the session is gone: the page says so once and stops trying.
  await page.goto(`${base}/`)
  await expect(page.locator("main")).toHaveAttribute("aria-busy", "false")
  await world.killServer()
  await world.start({ access: "worker-tools", repo, webDir: DIST, exchange: false })
  await expect(page.getByText("需要重新打开：在终端运行 pnpm c3code open。")).toBeVisible({ timeout: 30_000 })
  let requests = 0
  page.on("request", (r) => r.url().includes("/rpc") && (requests += 1))
  await page.waitForTimeout(4_000)
  expect(requests).toBe(0)
  expect(errors.filter((e) => !/WebSocket|401|Failed to load resource/.test(e))).toEqual([])
})

test("the real server: a small change, from typing it to a branch, with no plan", async ({ page }) => {
  test.setTimeout(120_000)
  const errors = errorsOf(page)
  const repo = makeRepo(dirs)
  world = new World({
    plan: { tasks: [], reviewer: null },
    behavior: {
      solo: { work: [{ kind: "file", path: "src/api/limit.txt", content: "new\n" }] },
    },
  })
  await world.start({ access: "worker-tools", repo, webDir: DIST, exchange: false })
  const base = `http://127.0.0.1:${world.port}`
  await page.goto(`${base}/auth/launch#${world.launchCredential.trim()}`)
  await page.waitForURL(`${base}/`)
  await expect(page.locator("main")).toHaveAttribute("aria-busy", "false")
  await page.getByRole("textbox", { name: "输入要做的事…" }).fill("加一个限制文件。")
  await page.keyboard.press("Enter")
  await approveUntil(page, async () => (await page.locator("[data-changes]").count()) > 0)
  await expect(page.locator("[data-changes]")).toContainText("改了 1 个文件")
  await expect(page.locator("[data-plan]")).toHaveCount(0)
  await page.getByLabel("我看过这些新增的文件").check()
  await expect(page.getByLabel("提交说明")).toHaveValue("加一个限制文件。")
  await page.getByLabel("提交说明").fill("加上限制文件")
  await page.getByLabel("分支名").fill("feat/limit")
  await page.getByRole("button", { name: "保存", exact: true }).click()
  await expect(page.locator("[data-saved]")).toContainText("feat/limit", { timeout: 30_000 })
  expect(gitIn(repo, "show", "feat/limit:src/api/limit.txt")).toContain("new")
  expect(gitIn(repo, "log", "-1", "--format=%B", "feat/limit").trim()).toBe("加上限制文件")
  expect(errors).toEqual([])
})

test("files and data need a session; another origin cannot connect", async ({ page }) => {
  const repo = makeRepo(dirs)
  world = new World({ plan: { tasks: [gitTask("api")], reviewer: null } })
  await world.start({ access: "worker-tools", repo, webDir: DIST, exchange: false })
  const base = `http://127.0.0.1:${world.port}`
  // No session: no interface files, and the page says how to open it.
  const index = await page.request.get(`${base}/`)
  expect(index.status()).toBe(401)
  expect(await index.text()).toContain("pnpm c3code open")
  // The launch page itself carries a Content-Security-Policy.
  const launch = await page.request.get(`${base}/auth/launch`)
  expect(launch.headers()["content-security-policy"]).toContain("script-src 'self'")
  // Signed in, then a page from another port (another origin, the same site, so the
  // SameSite cookie is sent) tries to open the RPC connection: the server refuses it.
  await page.goto(`${base}/auth/launch#${world.launchCredential.trim()}`)
  await page.waitForURL(`${base}/`)
  const other = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html" })
    response.end("<!doctype html><title>other</title>")
  })
  await new Promise<void>((done) => other.listen(0, "127.0.0.1", done))
  try {
    const port = (other.address() as AddressInfo).port
    await page.goto(`http://127.0.0.1:${port}/`)
    const result = await page.evaluate(
      (url) =>
        new Promise<string>((done) => {
          const ws = new WebSocket(url)
          ws.addEventListener("open", () => done("open"))
          ws.addEventListener("error", () => done("refused"))
          ws.addEventListener("close", () => done("refused"))
        }),
      `ws://127.0.0.1:${world.port}/rpc`,
    )
    expect(result).toBe("refused")
    // The same page cannot read the team over HTTP either.
    const read = await page.evaluate(
      (url) =>
        fetch(url, { credentials: "include" }).then(
          (r) => r.status,
          () => 0,
        ),
      `${base}/user/teams/team`,
    )
    expect([0, 401, 403]).toContain(read)
  } finally {
    other.close()
  }
})
