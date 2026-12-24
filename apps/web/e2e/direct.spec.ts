/**
 * v0.1.2, step 3 (DIRECT-TASK-DESIGN.md, 3d): one agent and the user. A small change goes from
 * typing it to a saved branch without a plan; it is saved again, and made into a team's start.
 */
import { expect, test, type Page } from "@playwright/test"
import { CHECKED_SCENES } from "../fixtures/scenes.ts"
import { announced, errorsOf, focused, open, pickTeam, TEAM, world } from "./helpers.ts"

const changes = (page: Page) => page.locator("[data-changes]")
const save = (page: Page) => changes(page).getByRole("button", { name: "保存", exact: true })
const say = async (page: Page, text: string) => {
  await page.getByRole("textbox", { name: "给 agent 的消息" }).fill(text)
  await page.keyboard.press("Enter")
}

test("a small change: typed, done, saved; then more, saved to the same branch", async ({ page }) => {
  const errors = errorsOf(page)
  await open(page, "empty")
  await expect(page.getByRole("radio", { name: "直接做" })).toBeChecked()
  await page.getByRole("textbox", { name: "输入要做的事…" }).fill("登录失败时写一行日志。")
  await page.keyboard.press("Enter")
  await expect(changes(page)).toContainText("改了 2 个文件")
  await expect(page.locator("[data-plan]")).toHaveCount(0)
  await expect(page.getByRole("button", { name: "团队消息" })).toHaveCount(0)

  // The new file has to be looked at first.
  await expect(page.getByLabel("提交说明")).toHaveValue("登录失败时写一行日志。")
  await expect(page.getByLabel("分支名")).toHaveValue(/^c3code\/\d{4}-[a-z]+$/)
  await page.getByLabel("分支名").fill("feat/login-log")
  await save(page).click()
  await expect(changes(page).getByRole("alert")).toBeVisible()
  await page.getByLabel("我看过这些新增的文件").check()
  await save(page).click()
  await expect(page.locator("[data-saved='feat/login-log']")).toBeFocused()
  expect(await announced(page)).toContainEqual(expect.stringContaining("feat/login-log"))

  await say(page, "再加一个测试。")
  await expect(changes(page)).toContainText("改了 3 个文件")
  await expect(page.locator("[data-saved]")).toHaveCount(0)
  await expect(page.getByLabel("分支名")).toHaveValue("feat/login-log")
  await expect(page.getByLabel("提交说明")).toHaveValue("再加一个测试。")
  await page.getByLabel("我看过这些新增的文件").check()
  await save(page).click()
  await expect(page.locator("[data-saved='feat/login-log']")).toBeVisible()
  expect(errors).toEqual([])
})

test("a branch that is taken: said in Chinese, and another name works", async ({ page }) => {
  await open(page, "direct")
  await page.getByLabel("我看过这些新增的文件").check()
  await page.getByLabel("分支名").fill("main")
  await save(page).click()
  await expect(page.locator("[data-save=failed]")).toContainText("已经有叫 main 的分支")
  expect(await focused(page)).toBe("分支名")
  await page.getByLabel("分支名").fill("feat/other")
  await save(page).click()
  await expect(page.locator("[data-saved='feat/other']")).toBeVisible()
  // All of it is saved; it can still go to a second branch.
  await page.getByRole("button", { name: "保存到另一个分支…" }).click()
  await expect(page.getByLabel("提交说明")).toHaveCount(0)
  await page.getByLabel("我看过这些新增的文件").check()
  await page.getByLabel("分支名").fill("feat/second")
  await save(page).click()
  await expect(page.locator("[data-saved='feat/second']")).toBeVisible()
})

test("the commit message: the user's own words stay, and it cannot be empty", async ({ page }) => {
  await open(page, "direct")
  await page.getByLabel("我看过这些新增的文件").check()
  await page.getByLabel("提交说明").fill(" ")
  await save(page).click()
  await expect(changes(page).getByRole("alert")).toHaveText("请写下提交说明。")
  await page.getByLabel("提交说明").fill("记录登录失败")
  await say(page, "再加一个测试。")
  await expect(changes(page)).toContainText("改了 3 个文件")
  await expect(page.getByLabel("提交说明")).toHaveValue("记录登录失败")
})

test("while the agent works, the last changes are shown and cannot be saved", async ({ page }) => {
  await open(page, "direct")
  await world(page, "world.hold(team, 'agent')")
  await say(page, "再加一个测试。")
  await expect(page.locator("[data-why]")).toHaveText("agent 做完这一轮后才能保存。")
  await expect(save(page)).toBeDisabled()
  await page.getByRole("button", { name: "看改动" }).click()
  await expect(page.locator("aside.panel")).toContainText("上一轮结束时的改动")
  await expect(page.locator("aside.panel")).toContainText("src/auth/log.ts")
})

test("made into a team, which starts from the changes; the task stays", async ({ page }) => {
  const errors = errorsOf(page)
  await open(page, "direct")
  await page.getByRole("button", { name: "转成团队…" }).click()
  const dialog = page.locator("dialog[open]")
  await expect(dialog.getByLabel("团队的目标")).toHaveValue("登录失败时写一行日志。")
  await dialog.getByLabel("团队的目标").fill("")
  await dialog.getByRole("button", { name: "新建团队任务" }).click()
  await expect(dialog.getByRole("alert")).toHaveText("请写下团队的目标。")
  await dialog.getByLabel("团队的目标").fill("再加上速率限制。")
  await dialog.getByRole("button", { name: "新建团队任务" }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByRole("heading", { name: /确认计划 · 第 1 版/ })).toBeVisible()
  await expect(page.locator(`[data-from="${TEAM}"]`)).toContainText("登录失败时写一行日志。")
  await page.getByRole("button", { name: "打开原来的任务" }).click()
  await expect(changes(page)).toContainText("改了 2 个文件")
  expect(errors).toEqual([])
})

test("changes nobody approved are confirmed before saving or making a team", async ({ page }) => {
  await open(page, "direct-unconfirmed")
  await expect(save(page)).toBeDisabled()
  await expect(page.getByRole("button", { name: "转成团队…" })).toHaveCount(0)
  await page.getByRole("button", { name: "确认这些改动" }).click()
  await expect(save(page)).toBeEnabled()
  await expect(page.getByRole("button", { name: "转成团队…" })).toBeVisible()
})

test("a repository that cannot be used says why, and is checked again", async ({ page }) => {
  await open(page, "direct-refused")
  await expect(page.locator("#tray")).toContainText("任务还没有开始")
  await expect(page.locator("#tray")).toContainText("this repository has no commit to start from")
  const now = (refused: string | null) =>
    world(
      page,
      `const r = world.record(team); r.script = { ...r.script, git: { ...r.script.git, refused: ${JSON.stringify(refused)} } }`,
    )
  // Another reason the second time, so the card is known to be the second one.
  await now("this repository is in the middle of a merge")
  await page.getByRole("button", { name: "再检查一次" }).click()
  await expect(page.locator("#tray")).toContainText("in the middle of a merge")
  await now(null)
  await page.getByRole("button", { name: "再检查一次" }).click()
  await expect(changes(page)).toContainText("改了 2 个文件")
  await expect(page.locator("#tray")).toHaveCount(0)
})

test("a stop is confirmed in the task's own words, and it can go on", async ({ page }) => {
  await open(page, "direct-working")
  await expect(page.locator("[data-warning=uncommitted-changes]")).toBeVisible()
  await page.locator(".strip").getByRole("button", { name: "停止任务" }).click()
  await page.locator("dialog[open]").getByRole("button", { name: "停止任务" }).click()
  await world(page, "for (const id of ['agent', 'stop:agent']) world.release(team, id)")
  await expect(page.locator("[data-team-status=stopped]")).toContainText("任务已停止")
  await page.getByRole("button", { name: "继续任务" }).click()
  await expect(page.getByText("继续了任务")).toBeVisible()
})

test("a direct task never speaks of a team or a lead", async ({ page }) => {
  for (const scene of CHECKED_SCENES.filter((s) => s.startsWith("direct"))) {
    await open(page, scene)
    for (const tab of ["", "open"]) {
      if (tab === "open") {
        await page.locator(".strip .worker, .strip .worker button").first().click()
        await expect(page.locator("aside.panel")).toBeVisible()
      }
      const words = await page.evaluate(() =>
        [...document.querySelectorAll("main, aside.panel")]
          .map((n) => {
            const copy = n.cloneNode(true) as HTMLElement
            copy.querySelectorAll("dialog, [data-source=agent], .scenes, select").forEach((x) => x.remove())
            return copy.textContent ?? ""
          })
          .join("\n"),
      )
      const own = words.replaceAll("转成团队…", "")
      expect(own, scene).not.toContain("团队")
      expect(own, scene).not.toContain("主 agent")
    }
  }
})

test("the choice of a team keeps the lead and its words", async ({ page }) => {
  await open(page, "empty")
  await pickTeam(page)
  await expect(page.getByRole("heading", { name: "要让团队做什么？" })).toBeVisible()
  await page.getByRole("textbox", { name: "输入目标…" }).fill("给登录接口加上速率限制。")
  await page.keyboard.press("Enter")
  await expect(page.getByRole("heading", { name: /确认计划 · 第 1 版/ })).toBeVisible()
})
