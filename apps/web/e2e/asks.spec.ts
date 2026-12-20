/** O6: approvals of an agent in a terminal, and commands that always need one. */
import { expect, test, type Page } from "@playwright/test"
import { axe, errorsOf, focused, open, world } from "./helpers.ts"

const approval = (page: Page) => world(page, `return world.snapshot(team).team.approvals.at(-1)`)
const card = (page: Page) => page.locator("[data-item=approval]")
const row = (page: Page) => page.locator(".strip").getByRole("button", { name: /在登录接口加上速率限制（Claude）/ })

test("a question open in both places: approved here, or answered in the terminal", async ({ page }) => {
  const errors = errorsOf(page)
  await open(page, "terminal-question")
  await expect(card(page)).toContainText("pnpm add rate-limiter-flexible")
  await expect(card(page).locator("[data-ask=open]")).toContainText("先回答的算数")
  await expect(row(page)).toContainText("在等你允许一个操作（Bash）")
  await expect(row(page)).toContainText("等你处理")
  // One question is one item, also after the wait for a question only the terminal can answer.
  await page.waitForTimeout(3_500)
  await expect(page.locator("#tray")).toContainText("第 1 项，共 1 项")
  expect((await axe(page)).violations).toEqual([])
  await card(page).getByRole("button", { name: "打开终端" }).click()
  await expect(page.getByRole("tab", { name: "终端" })).toHaveAttribute("aria-selected", "true")
  // Answered there: the card goes by itself.
  await world(
    page,
    `const a = world.snapshot(team).team.agents["w-backend"]; world.system(team, { _tag: "WithdrawApproval", agentId: a.id, launchId: a.launchId, key: "1-1" })`,
  )
  await expect(card(page)).toHaveCount(0)
  expect(errors).toEqual([])
})

test("declining says why in the same answer, with no word about a later message", async ({ page }) => {
  await open(page, "terminal-question")
  await card(page).getByRole("button", { name: "拒绝" }).click()
  await expect(card(page)).not.toContainText("下一条消息")
  await card(page).getByRole("textbox").fill("先不要加依赖")
  await card(page).getByRole("button", { name: "拒绝并发送说明" }).click()
  await expect(card(page)).toHaveCount(0)
  expect(await approval(page)).toMatchObject({ state: "denied", note: "先不要加依赖" })
  await expect(row(page)).toContainText("正在工作")
})

test("a question that waits for C3Code can be sent to the terminal", async ({ page }) => {
  await open(page, "terminal-held")
  await expect(card(page)).toContainText("src/auth/limit.ts")
  await expect(card(page).locator("[data-ask=held]")).toContainText("终端里还没有显示这个问题")
  expect((await axe(page)).violations).toEqual([])
  await card(page).getByRole("button", { name: "改到终端里回答" }).click()
  await expect(page.getByRole("tab", { name: "终端" })).toHaveAttribute("aria-selected", "true")
  expect(await focused(page)).toContain("在登录接口加上速率限制")
  expect(await approval(page)).toMatchObject({ state: "voided" })
  // It is open there now, and only there.
  await expect(page.locator("[data-item=in-terminal]")).toContainText("在终端里等你")
})

test("a guarded command says which entry it matched and has no way around", async ({ page }) => {
  await open(page, "terminal-guarded")
  await expect(card(page)).toContainText("pnpm test && git push origin main")
  await expect(card(page).locator("[data-ask=guarded]")).toContainText("「git push main」（没有写明分支的推送也算）")
  await expect(card(page).getByRole("button", { name: /终端/ })).toHaveCount(0)
  await expect(row(page)).toContainText("在等你批准一条命令")
  expect((await axe(page)).violations).toEqual([])
  await expect(page.locator("#tray-heading")).toContainText("守护命令")
  // Approving takes a second step that shows the command again, and can be taken back.
  await expect(card(page).getByRole("button", { name: "批准一次" })).toHaveCount(0)
  await card(page).getByRole("button", { name: "批准…" }).click()
  expect(await approval(page)).toMatchObject({ state: "pending" })
  expect(await focused(page)).toContain("确定要运行这条守护命令吗")
  await expect(card(page).locator("code.cmd")).toHaveText(Array(2).fill("pnpm test && git push origin main"))
  expect((await axe(page)).violations).toEqual([])
  await card(page).getByRole("button", { name: "取消" }).click()
  expect(await focused(page)).toContain("批准…")
  await card(page).getByRole("button", { name: "批准…" }).click()
  await card(page).getByRole("button", { name: "确认运行" }).click()
  await expect(card(page)).toHaveCount(0)
  expect((await approval(page)) as { state: string }).toMatchObject({ state: expect.stringMatching(/approved|done/) })
})

for (const width of [1280, 375])
  test(`clicking on in one place never answers a guarded command (${width} wide)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 })
    // Where an ordinary card has its approve button, and where each button of this card is.
    await open(page, "terminal-question")
    const places = [await card(page).getByRole("button", { name: "批准一次" }).boundingBox()]
    await open(page, "terminal-guarded")
    for (const name of ["拒绝", "批准…"])
      places.push(await card(page).getByRole("button", { name, exact: true }).boundingBox())
    for (const box of places)
      // The left edge, the middle and the right edge: the buttons differ in width.
      for (const part of [0.1, 0.5, 0.9]) {
        await open(page, "terminal-guarded")
        await expect(card(page)).toBeVisible()
        for (let i = 0; i < 6; i++) await page.mouse.click(box!.x + box!.width * part, box!.y + box!.height / 2)
        expect(await approval(page)).toMatchObject({ state: "pending" })
      }
    // Nor does Enter, pressed again and again on the approve button.
    await open(page, "terminal-guarded")
    await card(page).getByRole("button", { name: "批准…" }).focus()
    for (let i = 0; i < 6; i++) await page.keyboard.press("Enter")
    expect(await approval(page)).toMatchObject({ state: "pending" })
  })

for (const lines of [1, 30])
  test(`a small window shows what is confirmed (${lines} lines)`, async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 })
    await open(page, "terminal-guarded")
    const command = ["git push origin main", ...Array.from({ length: lines - 1 }, (_, i) => `echo line ${i}`)].join(
      "\n",
    )
    await world(
      page,
      `const a = world.snapshot(team).team.agents["w-backend"]
       const old = world.snapshot(team).team.approvals.at(-1)
       world.system(team, { _tag: "WithdrawApproval", agentId: a.id, launchId: a.launchId, key: old.key })
       world.system(team, { _tag: "RequestApproval", agentId: a.id, launchId: a.launchId, key: "9-9", request: { ...old.request, command: ${JSON.stringify(command)} }, ask: old.ask })`,
    )
    await expect(card(page).locator("code.cmd")).toContainText("git push origin main")
    await card(page).getByRole("button", { name: "批准…" }).click()
    const seen = await page.evaluate(() => {
      const body = document.querySelector("#tray .body")!.getBoundingClientRect()
      const shown = [...document.querySelectorAll("#tray code.cmd")].at(-1)!.getBoundingClientRect()
      const question = document.activeElement!.getBoundingClientRect()
      return { above: question.top - body.top, below: body.bottom - shown.top }
    })
    expect(seen.above).toBeGreaterThanOrEqual(-1)
    // At least the command's first line.
    expect(seen.below).toBeGreaterThan(30)
  })

test("a guarded command is declined with a note", async ({ page }) => {
  await open(page, "terminal-guarded")
  await card(page).getByRole("button", { name: "拒绝" }).click()
  await card(page).getByRole("textbox").fill("不要推送")
  await card(page).getByRole("button", { name: "拒绝并发送说明" }).click()
  await expect(card(page)).toHaveCount(0)
  expect(await approval(page)).toMatchObject({ state: "denied", note: "不要推送" })
})

test("the panel says what C3Code holds back there and what it cannot", async ({ page }) => {
  await open(page, "terminal")
  await row(page).click()
  await page.getByRole("tab", { name: "进程" }).click()
  const gate = page.locator("[data-gate=terminal]")
  await expect(gate).toContainText("这里会出审批卡片")
  await expect(gate).toContainText(
    "git push main、git push master、git push --force、terraform apply、terraform destroy",
  )
  await expect(gate).toContainText("不是安全边界")
  await open(page, "terminal-no-hooks")
  await row(page).click()
  await page.getByRole("tab", { name: "进程" }).click()
  await expect(gate).toContainText("hook 没有装好，所以 C3Code 不能审批")
})
