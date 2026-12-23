/**
 * Criteria 4, 5, 8 and 9: what C3Code itself says, which notices appear where, and that
 * nothing stops, sends or runs without the user's own step.
 */
import { expect, test } from "@playwright/test"
import { PROCESS_DETAIL } from "@c3code/contracts"
import { CHECKED_SCENES } from "../fixtures/scenes.ts"
import { FORBIDDEN, announced, errorsOf, open, ownWords, world } from "./helpers.ts"

const NO_PROCESS_NOTE = "没有找到仍在运行的进程。少数离开 agent 的系统程序可能找不到。"

test("C3Code's own words never claim a check it did not make, in any scene", async ({ page }) => {
  for (const scene of CHECKED_SCENES) {
    await open(page, scene)
    const words = await ownWords(page)
    for (const phrase of FORBIDDEN) expect(words, `${scene}: ${phrase}`).not.toContain(phrase)
  }
})

test("the server's fixed process reasons are shown in Chinese, in every scene", async ({ page }) => {
  for (const scene of CHECKED_SCENES) {
    await open(page, scene)
    const text = await page.locator("body").innerText()
    for (const english of Object.values(PROCESS_DETAIL)) expect(text, `${scene}: ${english}`).not.toContain(english)
  }
  await open(page, "interrupted")
  await expect(page.locator("#tray")).toContainText("C3Code 重启过，还没有检查它的进程")
})

for (const scene of ["stopped", "interrupted"]) {
  test(`${scene}: the process line says only what the check found`, async ({ page }) => {
    await open(page, scene)
    await expect(page.locator(`[data-team-status=${scene}]`)).toContainText(NO_PROCESS_NOTE)
  })
}

test("results and the review are quoted, with their source, and marked unverified", async ({ page }) => {
  await open(page, "ready")
  const results = page.locator("section.lead", { has: page.locator("blockquote[data-source=agent]") })
  await expect(results).toHaveCount(3)
  for (const result of await results.all()) {
    await expect(result.locator("blockquote .by")).toContainText("的原话")
  }
  await expect(page.locator("section.lead h2 .tag").first()).toHaveText("未验证")
  await expect(page.getByText("已交付不代表结果正确，C3Code 没有检查。").first()).toBeVisible()
})

test("what an agent said is in the conversation, with who said it, in order and with its lines", async ({ page }) => {
  await open(page, "said")
  const said = page.locator(".said")
  await expect(said).toHaveCount(2)
  await expect(said.first()).toContainText("我先看一下登录接口现在怎么限流。")
  await expect(said.first().locator(".by")).not.toBeEmpty()
  expect(await said.last().locator("p").innerText()).toContain("\n1. 每个 IP 每分钟最多 5 次\n2. ")
})

test("a plan with DeepSeek Harness shows its notices before it is approved", async ({ page }) => {
  await open(page, "plan-dsh")
  const notices = page.locator("[data-plan] [data-notice]")
  const ids = await notices.evaluateAll((n) => n.map((e) => e.getAttribute("data-notice")))
  expect(ids).toEqual(
    expect.arrayContaining([
      "cooperative-gate",
      "network-not-sandboxed",
      "every-action-asks",
      "content-to-deepseek",
      "no-resume",
    ]),
  )
  // Nothing has asked for a DeepSeek Harness process yet.
  const started = await world<number>(
    page,
    "return Object.values(world.snapshot(team).team.agents).filter((a) => a.provider === 'dsh').length",
  )
  expect(started).toBe(0)
})

test("the new-task page says, before the lead starts, that limits are not a cost cap", async ({ page }) => {
  await open(page, "empty")
  await expect(page.locator("[data-notice=cost]")).toContainText("不是费用上限")
})

test("a plan without DeepSeek Harness has no DeepSeek or cooperative-gate notice", async ({ page }) => {
  await open(page, "plan")
  const ids = await page
    .locator("[data-plan] [data-notice]")
    .evaluateAll((n) => n.map((e) => e.getAttribute("data-notice")))
  expect(ids).toContain("no-resume")
  expect(ids).not.toContain("content-to-deepseek")
  expect(ids).not.toContain("cooperative-gate")
})

test("Esc closes things and never stops the team", async ({ page }) => {
  await open(page, "working")
  await page.getByRole("button", { name: "团队消息" }).click()
  await page.keyboard.press("Escape")
  await page.keyboard.press("Escape")
  await page.getByRole("button", { name: "全部停止" }).click()
  await expect(page.locator("dialog[open]")).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(page.locator("dialog[open]")).toHaveCount(0)
  const status = await world<string>(page, "return world.snapshot(team).team.status")
  expect(status).toBe("active")
})

test("⌘Enter on an agent that cannot take a message mid-turn keeps the text and says why", async ({ page }) => {
  await open(page, "working")
  const box = page.getByRole("textbox", { name: "给主 agent 的消息" })
  await box.fill("现在就停下")
  await box.press("ControlOrMeta+Enter")
  await expect(box).toHaveValue("现在就停下")
  await expect(page.locator(".hintline")).toHaveText(/^不能立即发送/)
  await expect.poll(() => announced(page)).toContainEqual(expect.stringContaining("不能立即发送"))
})

test("messages left unsent by a stop are kept and never sent on their own", async ({ page }) => {
  await open(page, "working", 10)
  // The lead takes the first message and stays in that turn, so the second one queues.
  await world(page, "world.hold(team, 'lead')")
  const box = page.getByRole("textbox", { name: "给主 agent 的消息" })
  await box.fill("测试也跑一下")
  await box.press("Enter")
  await expect(page.locator(".stream .user").last()).toContainText("测试也跑一下")
  await box.fill("顺便加一个日志")
  await box.press("Enter")
  await expect(page.locator("[data-delivery=queued]")).toHaveCount(1)
  // Holding one stop keeps the team "stopping" until the page has shown it. Without this it was
  // stopped within milliseconds, and a busy computer missed it.
  await world(page, "world.hold(team, 'stop:lead')")
  await page.getByRole("button", { name: "全部停止" }).click()
  await page.locator("dialog[open]").getByRole("button", { name: "停止团队" }).click()
  await expect(page.locator("[data-team-status=stopping]")).toBeVisible()
  await world(page, "for (const id of ['lead', 'w-backend', 'w-tests', 'stop:lead']) world.release(team, id)")
  await expect(page.locator("[data-delivery=unsent]")).toHaveCount(1)
  await page.getByRole("button", { name: "继续团队" }).click()
  await expect(page.getByText("继续了团队")).toBeVisible()
  await page.waitForTimeout(300)
  await expect(page.locator("[data-delivery=unsent]")).toHaveCount(1)
  await expect(page.getByText("停止或重启后，消息不会自动发送。")).toBeVisible()
})

test("agent and user text is shown as text, never as markup", async ({ page }) => {
  const errors = errorsOf(page)
  await open(page, "empty")
  const goal = `<img src=x onerror="window.xssRan=1"><b>粗体</b>`
  await page.getByRole("textbox", { name: "输入要做的事…" }).fill(goal)
  await page.keyboard.press("Enter")
  await expect(page.locator(".user").first()).toHaveText(goal)
  await expect(page.locator(".stream img, .stream b")).toHaveCount(0)
  expect(await page.evaluate(() => (window as { xssRan?: number }).xssRan)).toBeUndefined()
  expect(errors).toEqual([])
})
