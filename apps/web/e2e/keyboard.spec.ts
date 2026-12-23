/**
 * Criterion 1: the core flow with the keyboard alone. Focus only moves with Tab, and the
 * test fails if a single pointer event happens. At each stop the focus must be visible.
 */
import { expect, test, type Page } from "@playwright/test"
import { errorsOf, expectNoPointer, focused, nextKey, open, tabTo } from "./helpers.ts"

const visible = async (page: Page) =>
  expect(await page.evaluate(() => document.activeElement?.matches(":focus-visible") ?? false)).toBe(true)

const go = async (page: Page, name: string | RegExp, opts?: { back?: boolean }) => {
  await tabTo(page, name, opts)
  await visible(page)
}

test("from a goal to a saved branch, with the keyboard only", async ({ page }) => {
  test.setTimeout(60_000)
  const errors = errorsOf(page)
  await open(page, "empty", 15)

  await go(page, "直接做")
  await page.keyboard.press("ArrowRight")
  expect(await focused(page)).toBe("团队")
  await go(page, "输入目标…")
  await page.keyboard.type("给登录接口加上速率限制。")
  await page.keyboard.press("Enter")

  // The plan, with its notices, waits for the user.
  await expect(page.getByRole("heading", { name: /确认计划 · 第 1 版/ })).toBeVisible()
  await go(page, "确认计划并开始")
  await page.keyboard.press("Enter")

  // The approval comes first. Approving moves focus to the next item's heading.
  await expect(page.locator("#tray-heading")).toContainText("请求运行命令")
  await expect(page.locator("#tray")).toContainText("第 1 项，共 2 项")
  await go(page, "批准一次")
  await page.keyboard.press("Enter")
  await expect(page.locator("#tray-heading")).toContainText("的问题")
  await expect(page.locator("#tray-heading")).toBeFocused()
  expect(await focused(page)).toContain("的问题")

  // Declining with a note has its own test below; here the question is answered.
  await go(page, "回答")
  await page.keyboard.type("账号和 IP 都计算。")
  await go(page, "发送回答")
  await page.keyboard.press("Enter")
  await expect(page.locator("#tray")).toHaveCount(0)
  expect(await focused(page)).toBe("给主 agent 的消息")

  // Team messages open in the panel; Esc closes it and focus goes back.
  await go(page, "团队消息", { back: true })
  await page.keyboard.press("Enter")
  await expect(page.locator("#panel-title")).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(page.locator("aside.panel")).toHaveCount(0)
  expect(await focused(page)).toBe("团队消息")

  // Results and review arrive; the merged changes can be saved to a new branch.
  await expect(page.getByText("审阅意见")).toBeVisible()
  await expect(page.locator("[data-finish=ready]")).toBeVisible()
  await go(page, "合并后的改动")
  await page.keyboard.press("Enter")
  await expect(page.locator("#panel-title")).toHaveText("合并后的改动")
  await page.keyboard.press("Escape")
  expect(await focused(page)).toBe("合并后的改动")
  // The files the result adds are confirmed first (M6: saving needs exactly this list).
  await go(page, "我看过这些新增的文件")
  await page.keyboard.press("Space")
  await go(page, "新分支名")
  await page.keyboard.type("c3code/login-limit")
  await go(page, "保存到新分支")
  await page.keyboard.press("Enter")
  await expect(page.getByText("已保存到本地分支 c3code/login-limit。没有推送。")).toBeVisible()

  await expectNoPointer(page)
  expect(errors).toEqual([])
})

test("decline an approval with a note, with the keyboard only", async ({ page }) => {
  const errors = errorsOf(page)
  await open(page, "needs", 15)
  await go(page, "拒绝")
  await page.keyboard.press("Enter")
  // The note field takes focus; the agent cannot read it in its reply, so it says when it goes.
  await expect(page.getByRole("textbox", { name: "拒绝说明（可选）" })).toBeFocused()
  await page.keyboard.type("先不要跑全部测试，只跑登录相关的。")
  await go(page, "拒绝并发送说明")
  await page.keyboard.press("Enter")
  await expect(page.locator("#tray-heading")).toBeFocused()
  await expect(page.locator("#tray-heading")).toContainText("的问题")
  await expect(page.locator("[data-record=approval]")).toContainText("拒绝")
  await expect(page.locator("[data-record=approval]")).toContainText("说明：先不要跑全部测试，只跑登录相关的。")
  await expectNoPointer(page)
  expect(errors).toEqual([])
})

test("stop the team and continue it, with the keyboard only", async ({ page }) => {
  const errors = errorsOf(page)
  await open(page, "needs", 15)
  await go(page, "全部停止")
  await page.keyboard.press("Enter")
  // The confirmation opens on "cancel", so Enter alone never stops a team.
  await expect(page.locator("dialog[open]")).toBeVisible()
  expect(await focused(page)).toBe("取消")
  await page.keyboard.press(nextKey(page))
  expect(await focused(page)).toBe("停止团队")
  await page.keyboard.press("Enter")
  await expect(page.locator("[data-team-status=stopped]")).toContainText(
    "没有找到仍在运行的进程。少数离开 agent 的系统程序可能找不到。",
  )
  await go(page, "继续团队")
  await page.keyboard.press("Enter")
  await expect(page.getByText("继续了团队")).toBeVisible()
  await expectNoPointer(page)
  expect(errors).toEqual([])
})
