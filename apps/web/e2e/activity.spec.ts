/** O4: an agent in a terminal says what it is doing, who reported it, and what it waits for. */
import { expect, test, type Page } from "@playwright/test"
import { announced, axe, errorsOf, focused, open, world } from "./helpers.ts"

const AGENT = `const a = world.snapshot(team).team.agents["w-backend"]; const launch = { agentId: "w-backend", launchId: a.launchId };`
const hook = (page: Page, fact: string) =>
  world(
    page,
    `${AGENT} world.system(team, { _tag: "RecordHook", ...launch, at: new Date().toISOString(), fact: { session: "s1", ${fact} } })`,
  )
const ASK = `_tag: "Ask", waitingFor: "permission", tool: "Bash"`
const row = (page: Page) => page.locator(".strip").getByRole("button", { name: /在登录接口加上速率限制（Claude）/ })

test("a question open in the terminal comes to the user, who opens the terminal from it", async ({ page }) => {
  const errors = errorsOf(page)
  await open(page, "terminal")
  await expect(row(page)).toContainText("正在工作 · 来自它的 hook")
  const asked = Date.now()
  await hook(page, ASK)
  await expect(row(page)).toContainText("在终端里等你允许一个操作（Bash） · 来自它的 hook")
  await expect(page.locator("#tray")).toHaveCount(0)
  const item = page.locator("[data-item=in-terminal]")
  await expect(item).toContainText("在终端里等你")
  expect(Date.now() - asked).toBeGreaterThan(2_500)
  await expect(row(page)).toContainText("等你处理")
  expect((await announced(page)).some((t) => t.includes("新的待处理事项"))).toBe(true)
  expect((await axe(page)).violations).toEqual([])

  await item.getByRole("button", { name: "打开终端" }).click()
  await expect(page.getByRole("tab", { name: "终端" })).toHaveAttribute("aria-selected", "true")
  await expect(page.locator("[data-terminal=live]")).toBeVisible()
  expect(await focused(page)).toContain("在登录接口加上速率限制")
  expect((await axe(page)).violations).toEqual([])
  // Answered in the terminal: it goes by itself.
  await hook(page, `_tag: "ToolEnd", tool: "Bash"`)
  await expect(item).toHaveCount(0)
  expect(errors).toEqual([])
})

test("a question its CLI approves by itself never reaches the user", async ({ page }) => {
  await open(page, "terminal")
  await hook(page, ASK)
  await expect(row(page)).toContainText("等你允许")
  await hook(page, `_tag: "ToolEnd", tool: "Bash"`)
  await page.waitForTimeout(3_500)
  await expect(page.locator("#tray")).toHaveCount(0)
  expect((await announced(page)).some((t) => t.includes("等你处理") || t.includes("待处理"))).toBe(false)
})

test("text left in the input box holds messages back, until the user says the box is empty", async ({ page }) => {
  await open(page, "terminal")
  await hook(page, `_tag: "TurnEnd", prompt: "p1", outcome: "completed"`)
  await expect(row(page)).toContainText("空闲")
  await world(page, `${AGENT} world.system(team, { _tag: "RecordDraft", ...launch })`)
  await row(page).click()
  await page.getByRole("tab", { name: "终端" }).click()
  await expect(page.locator("[data-holding=draft]")).toContainText("你在终端的输入框里输入过内容")
  await page.getByRole("button", { name: "它在等输入，输入框是空的" }).click()
  await expect(page.locator("[data-holding]")).toHaveCount(0)
  expect(await world(page, `return world.snapshot(team).team.agents["w-backend"].draft`)).toBe(false)
})

test("without the hook, says so and how to install it", async ({ page }) => {
  const errors = errorsOf(page)
  await open(page, "terminal-no-hooks")
  await expect(row(page)).toContainText("还没有收到它的状态报告")
  await row(page).click()
  await page.getByRole("tab", { name: "终端" }).click()
  await expect(page.locator("[data-hooks=not-installed]")).toContainText("pnpm c3code hooks install")
  await expect(page.locator("[data-terminal=live]")).toBeVisible()
  const idle = page.getByRole("button", { name: "它在等输入，输入框是空的" })
  await expect(idle).toHaveCount(0)
  await world(
    page,
    `world.user({ teamId: team, requestId: "m1", command: { _tag: "SendToAgent", agentId: "w-backend", text: "one more thing" } })`,
  )
  await expect(page.locator("[data-holding=not-known]")).toContainText("有 1 条消息在排队")
  await expect(idle).toBeVisible()
  // The terminal still has room, and nothing is cut off, also in a narrow window.
  for (const size of [
    { width: 1320, height: 860 },
    { width: 480, height: 700 },
  ]) {
    await page.setViewportSize(size)
    await expect
      .poll(() =>
        page.evaluate(() => {
          const box = document.querySelector(".term")!.getBoundingClientRect()
          return box.height >= 119 && box.bottom <= innerHeight && document.documentElement.scrollWidth <= innerWidth
        }),
      )
      .toBe(true)
  }
  expect((await axe(page)).violations).toEqual([])
  // The user's word is enough for the message to go.
  await page.setViewportSize({ width: 1320, height: 860 })
  await idle.click()
  await expect(page.locator("[data-holding]")).toHaveCount(0)
  await expect
    .poll(() =>
      world(page, `return world.snapshot(team).team.messages.filter((m) => m.to === "w-backend").at(-1).delivery`),
    )
    .toBe("delivered")
  expect(errors).toEqual([])
})
