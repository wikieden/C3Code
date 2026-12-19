/** O7: installing and removing C3Code's hook in the interface. The settings are simulated. */
import { expect, type Page, test } from "@playwright/test"
import { axe, errorsOf, expectNoPointer, open, tabTo, world } from "./helpers.ts"

const setup = (page: Page, provider: string) => world(page, `return world.hooks.setup.get("${provider}")`)
const hooks = (page: Page, code: string) => world(page, `const { hooks } = world; ${code}`)
const row = (page: Page, provider: string) => page.locator(`[data-hook=${provider}]`)

test("lists the files first, changes nothing when cancelled, and installs with the keyboard alone", async ({
  page,
}) => {
  const errors = errorsOf(page)
  await open(page, "empty")
  await expect(row(page, "claude")).toContainText("没有安装")
  await expect(row(page, "codex")).toContainText("已安装")
  await tabTo(page, "安装 Claude 的 hook")
  await page.keyboard.press("Enter")
  const dialog = page.getByRole("dialog", { name: "给 Claude 安装 C3Code 的 hook？" })
  await expect(dialog).toHaveAttribute("data-hook-step", "shown")
  await expect(dialog).toContainText("/Users/you/.claude/settings.json")
  await expect(dialog).toContainText("settings.json.pre-c3code")
  await expect(dialog).toContainText("这不是安全边界")
  expect((await axe(page)).violations).toEqual([])

  // Esc cancels, and focus goes back to the button.
  await page.keyboard.press("Escape")
  await expect(dialog).toBeHidden()
  await expect(page.getByRole("button", { name: "安装 Claude 的 hook" })).toBeFocused()
  expect(await setup(page, "claude")).toBe("not-installed")

  await page.keyboard.press("Enter")
  await expect(dialog).toHaveAttribute("data-hook-step", "shown")
  await tabTo(page, "安装")
  await page.keyboard.press("Enter")
  await expect(dialog).toContainText("Claude 的 hook 已安装")
  await tabTo(page, "关闭")
  await page.keyboard.press("Enter")
  await expect(row(page, "claude")).toContainText("已安装")
  expect(await setup(page, "claude")).toBe("installed")
  await expectNoPointer(page)
  expect(errors).toEqual([])
})

test("a file that changed after looking: nothing is written, and the user can look again", async ({ page }) => {
  await open(page, "empty")
  await hooks(
    page,
    `hooks.refuse = "the settings changed since you looked; look at the files again"; hooks.kept = ["/Users/you/.codex/hooks.json.pre-c3code"]`,
  )
  await page.getByRole("button", { name: "卸载 Codex 的 hook" }).click()
  const dialog = page.getByRole("dialog")
  await dialog.getByRole("button", { name: "卸载" }).click()
  await expect(dialog).toContainText("没有完成：the settings changed since you looked")
  expect(await setup(page, "codex")).toBe("installed")
  await dialog.getByRole("button", { name: "重新查看" }).click()
  await dialog.getByRole("button", { name: "卸载" }).click()
  await expect(dialog).toContainText("所以这些副本留着")
  await expect(dialog).toContainText("hooks.json.pre-c3code")
  await dialog.getByRole("button", { name: "关闭" }).click()
  await expect(row(page, "codex")).toContainText("没有安装")
})

test("settings C3Code cannot read offer nothing; changed ones can be installed again or removed", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 620 })
  await open(page, "empty")
  await hooks(page, `hooks.setup.set("claude", "changed"); hooks.setup.set("codex", "unreadable")`)
  // The list is read again after any change.
  await page.getByRole("button", { name: "安装 Claude 的 hook" }).click()
  await page.getByRole("dialog").getByRole("button", { name: "安装" }).click()
  await page.getByRole("dialog").getByRole("button", { name: "关闭" }).click()
  await expect(row(page, "codex")).toContainText("读不懂它的设置文件")
  await expect(row(page, "codex").getByRole("button")).toHaveCount(0)
  await hooks(page, `hooks.setup.set("claude", "changed")`)
  await page.getByRole("button", { name: "卸载 Claude 的 hook" }).click()
  await page.getByRole("dialog").getByRole("button", { name: "卸载" }).click()
  await page.getByRole("dialog").getByRole("button", { name: "关闭" }).click()
  await expect(row(page, "claude")).toContainText("没有安装")
})

test("an agent started without the hook offers it, and then says it counts after a restart", async ({ page }) => {
  await open(page, "terminal-no-hooks")
  await page
    .locator(".strip")
    .getByRole("button", { name: /在登录接口加上速率限制（Claude）/ })
    .click()
  await page.getByRole("tab", { name: "终端" }).click()
  await page.getByRole("button", { name: "安装 hook……" }).click()
  await page.getByRole("dialog").getByRole("button", { name: "安装" }).click()
  await page.getByRole("dialog").getByRole("button", { name: "关闭" }).click()
  await expect(page.locator("[data-hooks=not-installed]")).toContainText("重新启动以后才会用上它")
  await expect(page.getByRole("button", { name: "安装 hook……" })).toHaveCount(0)
})
