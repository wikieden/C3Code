/**
 * M7 step 10: the Git layer's views on M6's contracts, and the commands M7 added (3.3).
 * The simulated backend runs the server's own rules; its Git steps are scripted (world.ts).
 * Criteria 1 (conflict and save with the keyboard), 5 (a conflict does not move focus) and
 * 10 (queued messages swap with the box) on the Git scenes.
 */
import { expect, test, type Page } from "@playwright/test"
import { announced, axe, errorsOf, expectNoPointer, focused, open, tabTo, world } from "./helpers.ts"

const visible = async (page: Page) =>
  expect(await page.evaluate(() => document.activeElement?.matches(":focus-visible") ?? false)).toBe(true)

const go = async (page: Page, name: string | RegExp, opts?: { back?: boolean }) => {
  await tabTo(page, name, opts)
  await visible(page)
}

const box = (page: Page) => page.getByRole("textbox", { name: "给主 agent 的消息" })
const team = <A>(page: Page, expr: string) => world<A>(page, `return world.snapshot(team).team${expr}`)

test("a conflict, the merged changes and saving, with the keyboard only", async ({ page }) => {
  test.setTimeout(60_000)
  const errors = errorsOf(page)
  await open(page, "conflict", 15)
  await expect(page.locator("#tray-heading")).toContainText("有冲突")

  // The three versions open in the panel; Esc returns focus to the button.
  await go(page, "查看冲突对比")
  await page.keyboard.press("Enter")
  await expect(page.locator("#panel-title")).toBeFocused()
  await expect(page.locator("aside.panel")).toContainText("已合并的版本")
  await expect(page.locator("aside.panel")).toContainText("await rateLimit.check(input.account)")
  await page.keyboard.press("Escape")
  expect(await focused(page)).toBe("查看冲突对比")

  // The worker resolves it as the lead proposed (a rework). Focus goes back to the box.
  await go(page, "让执行 agent 按方案解决")
  await page.keyboard.press("Enter")
  await expect(page.locator("#tray")).toHaveCount(0)
  expect(await focused(page)).toBe("给主 agent 的消息")
  await expect(page.locator("[data-record=resolve]")).toContainText("让执行 agent 按方案解决冲突")

  await expect(page.locator("[data-finish=ready]")).toBeVisible({ timeout: 15_000 })
  await go(page, "合并后的改动", { back: true })
  await page.keyboard.press("Enter")
  await expect(page.locator("aside.panel")).toContainText("来自任务「为速率限制写测试」")
  await page.keyboard.press("Escape")

  // Saving without confirming the new files says so and does nothing.
  await go(page, "新分支名")
  await page.keyboard.type("c3code/login-limit")
  await go(page, "保存到新分支")
  await page.keyboard.press("Enter")
  await expect(page.getByRole("alert")).toHaveText("请先确认新增的文件。")
  await go(page, "我看过这些新增的文件", { back: true })
  await page.keyboard.press("Space")
  await go(page, "保存到新分支")
  await page.keyboard.press("Enter")
  await expect(page.locator("[data-saved='c3code/login-limit']")).toContainText("没有推送")
  expect(await team<string>(page, ".git.save.status")).toBe("saved")
  await expectNoPointer(page)
  expect(errors).toEqual([])
})

test("resolving the conflict myself: a second step, what to do, then 'resolved'", async ({ page }) => {
  await open(page, "conflict", 10)
  const by = () => team<string | null>(page, ".git.merge.conflict.by")
  await page.getByRole("button", { name: "我自己解决…" }).click()
  expect(await by()).toBeNull()
  expect(await focused(page)).toContain("不能再交给 agent")
  expect((await axe(page)).violations).toEqual([])
  await page.getByRole("button", { name: "取消" }).click()
  expect(await focused(page)).toContain("我自己解决…")
  await page.getByRole("button", { name: "我自己解决…" }).click()
  await page.getByRole("button", { name: "确定自己解决" }).click()
  const steps = page.locator("[data-conflict=steps]")
  await expect(steps).toContainText("/tmp/c3code/conflicts/login-limit/src/auth/login.ts")
  await expect(steps).toContainText("<<<<<<<")
  expect(await by()).toBe("user")
  expect(await focused(page)).toContain("接下来")
  // The item stays, and focus with it, until the user says it is resolved.
  await page.getByRole("button", { name: "我已解决" }).click()
  await expect(page.locator("#tray")).toHaveCount(0)
  await expect(page.locator("[data-finish=ready]")).toBeVisible({ timeout: 15_000 })
  expect(await team<number>(page, ".git.reworks")).toBe(0)
})

test("clicking on in one place never takes a conflict from the agents", async ({ page }) => {
  await open(page, "conflict")
  const at = (await page.getByRole("button", { name: "我自己解决…" }).boundingBox())!
  for (const part of [0.1, 0.5, 0.9]) {
    await open(page, "conflict")
    for (let i = 0; i < 6; i++) await page.mouse.click(at.x + at.width * part, at.y + at.height / 2)
    expect(await team(page, ".git.merge.conflict.by")).toBeNull()
  }
})

test("before the lead proposes, the card says to wait, and then shows the proposal", async ({ page }) => {
  await open(page, "conflict-waiting", 10)
  const tray = page.locator("#tray")
  await expect(tray).toContainText("正在等主 agent 提出方案，现在不用操作")
  await expect(page.getByRole("button", { name: "让执行 agent 按方案解决" })).toBeDisabled()
  await world(page, "world.release(team, 'lead')")
  await expect(tray).toContainText("主 agent 提出了方案，由你决定怎么解决")
  await expect(tray).not.toContainText("正在等主 agent")
  await expect(page.getByRole("button", { name: "让执行 agent 按方案解决" })).toBeEnabled()
})

test("a conflict handed back unresolved is shown again, and can go back to the agent or the user", async ({ page }) => {
  await open(page, "conflict-left", 10)
  const tray = page.locator("#tray")
  await expect(page.locator("#tray-heading")).toContainText("的冲突还没有解决")
  await expect(tray).toContainText("下面的文件里还有冲突标记，所以没有合并")
  await expect(tray).toContainText("src/auth/login.ts")
  await expect(page.locator("[data-record=git]").last()).toContainText("交回时冲突还没有解决")
  await page.getByRole("button", { name: "让执行 agent 按方案解决" }).click()
  // The second rework is the last one.
  await expect(tray).toContainText("不能再交给 agent", { timeout: 15_000 })
  await expect(page.getByRole("button", { name: "让执行 agent 按方案解决" })).toBeDisabled()
  await page.getByRole("button", { name: "我自己解决…" }).click()
  await page.getByRole("button", { name: "确定自己解决" }).click()
  await page.getByRole("button", { name: "我已解决" }).click()
  await expect(tray).toHaveCount(0)
  expect(await team<number>(page, ".git.merge.entries.length")).toBe(2)
})

test("'resolved' with markers left says each time which files are not done", async ({ page }) => {
  await open(page, "conflict-markers", 10)
  const left = page.locator("#tray").getByRole("alert")
  const body = page.locator("#tray .body")
  // In view in a small window too, and again after the user scrolled away from it.
  const shown = async () => {
    const [a, b] = [await left.boundingBox(), await body.boundingBox()]
    return a!.y >= b!.y - 1 && a!.y + 24 <= b!.y + b!.height
  }
  await expect(left).toContainText("还不能合并（检查了 1 次）")
  await expect(left).toContainText("src/auth/login.ts")
  expect(await shown()).toBe(true)
  await page.setViewportSize({ width: 375, height: 667 })
  await body.evaluate((el) => el.scrollTo(0, el.scrollHeight))
  expect(await shown()).toBe(false)
  await page.getByRole("button", { name: "我已解决" }).click()
  await expect(left).toContainText("还不能合并（检查了 2 次）")
  expect(await shown()).toBe(true)
  await page.getByRole("button", { name: "我已解决" }).click()
  await expect(page.locator("#tray")).toHaveCount(0)
})

test("a conflict arriving while the user types takes neither focus nor text", async ({ page }) => {
  const errors = errorsOf(page)
  await open(page, "conflict-arrives", 10)
  await box(page).focus()
  await page.keyboard.type("合并时请保留")
  await world(page, "world.release(team, 'w-backend'); world.release(team, 'w-tests')")
  await expect(page.locator("#tray")).toContainText("有冲突", { timeout: 15_000 })
  await expect(box(page)).toBeFocused()
  await page.keyboard.type("原来的接口")
  await expect(box(page)).toHaveValue("合并时请保留原来的接口")
  expect(errors).toEqual([])
})

test("every repository warning is acknowledged before the plan can be approved", async ({ page }) => {
  await open(page, "plan-dirty")
  const card = page.locator("[data-plan]")
  await expect(card.locator("[data-warning]")).toHaveCount(2)
  // A detail that only repeats the sentence in English is not shown; one with specifics is,
  // labelled as the check's own wording.
  await expect(card.locator("[data-warning=shallow-clone]")).not.toContainText("shallow clone")
  await expect(card.locator("[data-warning=uncommitted-changes]")).toContainText("检查的原文：")
  await card.getByRole("button", { name: "确认计划并开始" }).click()
  await expect(card.getByRole("alert")).toHaveText("还有仓库的提醒没有勾选。")
  await expect(card.getByRole("checkbox").first()).toBeFocused()
  for (const check of await card.getByRole("checkbox").all()) await check.check()
  await card.getByRole("button", { name: "确认计划并开始" }).click()
  await expect(page.locator("[data-record=plan]")).toContainText("确认了第 1 版计划")
  expect(await team<ReadonlyArray<string>>(page, ".git.inspection.warnings.map((w) => w.kind)")).toEqual([
    "uncommitted-changes",
    "shallow-clone",
  ])
})

test("a repository C3Code cannot use cannot be started", async ({ page }) => {
  await open(page, "plan-refused")
  await expect(page.locator("[data-plan]")).toContainText("this repository has no commit to start from")
  await expect(page.getByRole("button", { name: "确认计划并开始" })).toBeDisabled()
})

test("another agent for a task: its notices show, and the task starts on it", async ({ page }) => {
  await open(page, "plan")
  const card = page.locator("[data-plan]")
  await expect(card.locator("[data-notice=content-to-deepseek]")).toHaveCount(0)
  await card.getByRole("combobox", { name: "agent：在登录接口加上速率限制" }).selectOption("dsh")
  await expect(card.locator("[data-notice=content-to-deepseek]")).toHaveCount(1)
  await card.getByRole("button", { name: "确认计划并开始" }).click()
  await expect(page.locator("[data-record=plan]")).toContainText("在登录接口加上速率限制 → DeepSeek Harness")
  await expect.poll(() => team<string>(page, ".agents['w-backend']?.provider")).toBe("dsh")
})

for (const [scene, button, decided] of [
  ["outside", "接受这些改动", "接受了任务「为速率限制写测试」范围以外的改动"],
  ["unconfirmed", "确认这些改动", "确认了任务「在登录接口加上速率限制」没有经过审批的改动"],
  ["blocked", "再检查一次", "再检查一次"],
] as const) {
  test(`${scene}: the user's decision is sent, recorded, and the result can then be saved`, async ({ page }) => {
    await open(page, scene, 10)
    await expect(page.locator("[data-finish=ready]")).toHaveCount(0)
    await page.locator("#tray").getByRole("button", { name: button }).click()
    await expect(page.locator("#tray")).toHaveCount(0)
    await expect(page.locator(".record").filter({ hasText: decided })).toHaveCount(1)
    await expect(page.locator("[data-finish=ready]")).toBeVisible({ timeout: 15_000 })
  })
}

for (const scene of ["outside", "unconfirmed"] as const) {
  test(`${scene}: the card can send the task back instead, before every task is done`, async ({ page }) => {
    await open(page, scene, 10)
    const tray = page.locator("#tray")
    await tray.getByRole("button", { name: "让它返工" }).click()
    await expect(tray.getByRole("textbox", { name: "希望怎么修改" })).toBeFocused()
    await tray.getByRole("button", { name: "发送返工要求" }).click()
    await expect(tray.getByRole("alert")).toHaveText("请写下希望怎么修改。")
    await tray.getByRole("button", { name: "取消" }).click()
    await expect(tray.getByRole("button", { name: "让它返工" })).toBeFocused()
    await tray.getByRole("button", { name: "让它返工" }).click()
    await tray.getByRole("textbox", { name: "希望怎么修改" }).fill("只改范围里的文件。")
    await tray.getByRole("button", { name: "发送返工要求" }).click()
    await expect(page.locator("[data-record=rework]")).toBeVisible()
    expect(await team<number>(page, ".git.reworks")).toBe(1)
  })
}

test("a failed save says why and can be tried again with another name", async ({ page }) => {
  await open(page, "save-failed", 10)
  await expect(page.locator("[data-finish]")).toContainText("a branch named main already exists")
  await page.getByRole("checkbox", { name: "我看过这些新增的文件" }).check()
  await page.getByRole("textbox", { name: "新分支名" }).fill("c3code/second-try")
  await page.getByRole("button", { name: "保存到新分支" }).click()
  await expect(page.locator("[data-saved='c3code/second-try']")).toBeVisible()
})

test("a review the result has outgrown is marked stale", async ({ page }) => {
  await open(page, "review-stale")
  await expect(page.locator("[data-finish=stale]")).toContainText("之前的审阅已过期")
  await expect(page.getByRole("button", { name: "保存到新分支" })).toBeDisabled()
})

test("rework one task from the result, then the review runs again", async ({ page }) => {
  await open(page, "ready", 10)
  await page.getByRole("button", { name: "让一个任务返工" }).click()
  await page.getByRole("combobox", { name: "任务" }).selectOption("tests")
  await page.getByRole("textbox", { name: "希望怎么修改" }).fill("也测一下 Retry-After。")
  await page.getByRole("button", { name: "发送返工要求" }).click()
  await expect(page.locator("[data-record=rework]")).toContainText("让任务「为速率限制写测试」返工")
  await expect(page.locator("[data-finish=ready]")).toBeVisible({ timeout: 15_000 })
  expect(await team<number>(page, ".git.reworks")).toBe(1)
  await page.getByRole("button", { name: "让一个任务返工" }).click()
  await expect(page.getByText("这个团队还可以返工 1 次。")).toBeVisible()
})

test("stop one agent from its panel; the team goes on; then continue it", async ({ page }) => {
  const errors = errorsOf(page)
  await open(page, "working", 10)
  await page
    .locator(".strip")
    .getByRole("button", { name: /在登录接口加上速率限制（Claude）/ })
    .click()
  await page.getByRole("tab", { name: "进程" }).click()
  await expect(page.locator("[data-gate=full]")).toContainText("每条命令和改动都先问你")
  // From the keyboard: Safari does not focus a button on a click, so focus would have nowhere to return.
  await page.getByRole("button", { name: "停止这个 agent" }).focus()
  await page.keyboard.press("Enter")
  const dialog = page.locator("dialog[open]")
  await expect(dialog).toContainText("停止 在登录接口加上速率限制（Claude）？")
  await expect(dialog.getByRole("button", { name: "取消" })).toBeFocused()
  await dialog.getByRole("button", { name: "停止这个 agent" }).click()
  // Focus is back on the button that asked, which now says it cannot be pressed again.
  await expect(page.getByRole("button", { name: "停止这个 agent" })).toBeFocused()
  await expect(page.getByRole("button", { name: "停止这个 agent" })).toHaveAttribute("aria-disabled", "true")
  await expect(page.locator("#tray-heading")).toContainText("已停止")
  expect(await team<string>(page, ".status")).toBe("active")
  expect(await team<string>(page, ".agents['w-tests'].process")).toBe("running")
  await expect(page.locator("[data-record=stop-agent]")).toBeVisible()
  await page.locator("#tray").getByRole("button", { name: "让它继续" }).click()
  await expect(page.locator("#tray")).toHaveCount(0)
  await expect.poll(() => team<string>(page, ".agents['w-backend'].process")).toBe("running")
  expect(errors).toEqual([])
})

test("an agent whose process ended on its own is shown, and can be continued", async ({ page }) => {
  await open(page, "agent-exited", 10)
  await expect(page.locator("#tray-heading")).toContainText("的进程意外结束了")
  await expect(page.locator("#tray")).toContainText("C3Code 不会自动重启它")
  await page.locator("#tray").getByRole("button", { name: "让它继续" }).click()
  await expect(page.locator("#tray")).toHaveCount(0)
  await expect.poll(() => team<string>(page, ".agents['w-backend'].process")).toBe("running")
})

test("an agent stopped at the work limit says why, and can be continued", async ({ page }) => {
  await open(page, "agent-limit", 10)
  await expect(page.locator("#tray-heading")).toContainText("连续工作满 30 分钟，已停下")
  await expect(page.locator("#tray")).toContainText("等你处理的时间不算在内")
  await expect(page.locator("#tray").getByRole("button", { name: "给主 agent 发消息" })).toBeVisible()
  await expect(page.locator("[data-record=limit]")).toContainText("C3Code 停止了它")
  expect(await team<string>(page, ".status")).toBe("active")
  expect(await team<string>(page, ".agents['w-tests'].process")).toBe("running")
  await page.locator("#tray").getByRole("button", { name: "让它继续" }).click()
  await expect(page.locator("#tray")).toHaveCount(0)
  await expect.poll(() => team<string>(page, ".agents['w-backend'].process")).toBe("running")
})

test("a lead stopped at the work limit is not offered a message it cannot read", async ({ page }) => {
  await open(page, "lead-limit", 10)
  await expect(page.locator("#tray-heading")).toContainText("连续工作满 30 分钟，已停下")
  await expect(page.locator("#tray").getByRole("button", { name: "给主 agent 发消息" })).toHaveCount(0)
  await page.locator("#tray").getByRole("button", { name: "让它继续" }).click()
  await expect.poll(() => team<string>(page, ".agents['lead'].process")).toBe("running")
})

test("a message straight to one agent; the lead gets it too", async ({ page }) => {
  await open(page, "working", 10)
  await page
    .locator(".strip")
    .getByRole("button", { name: /为速率限制写测试（Codex）/ })
    .click()
  await page.getByRole("tab", { name: "消息" }).click()
  await page.getByRole("textbox", { name: "给 为速率限制写测试（Codex） 的消息" }).fill("用现有的 helper。")
  await page.keyboard.press("Enter")
  await expect(page.locator(".stream .user").last()).toContainText("发给 为速率限制写测试（Codex）（主 agent 也收到）")
  const sent = await team<ReadonlyArray<string>>(
    page,
    ".messages.filter((m) => m.kind === 'user' && m.body.text === '用现有的 helper。').map((m) => m.to)",
  )
  expect(sent).toEqual(["w-tests", "lead"])
})

test("editing a queued message swaps it with the box; deleting takes it back", async ({ page }) => {
  await open(page, "working", 10)
  await world(page, "world.hold(team, 'lead')")
  await box(page).fill("先看一下日志")
  await box(page).press("Enter")
  await expect(page.locator(".stream .user").last()).toContainText("先看一下日志")
  await box(page).fill("再加一个测试")
  await box(page).press("Enter")
  await expect(page.locator("[data-delivery=queued]")).toHaveCount(1)

  // A draft in the box is kept aside while the queued message is edited.
  await box(page).fill("草稿")
  await page.getByRole("button", { name: "编辑：再加一个测试" }).click()
  await expect(box(page)).toBeFocused()
  await expect(box(page)).toHaveValue("再加一个测试")
  await box(page).fill("再加两个测试")
  await box(page).press("Enter")
  await expect(page.locator("[data-delivery=queued]")).toContainText("再加两个测试")
  await expect(box(page)).toHaveValue("草稿")

  await page.getByRole("button", { name: "删除：再加两个测试" }).click()
  await expect(page.locator("[data-delivery=queued]")).toHaveCount(0)
  await expect(page.locator(".stream .user").filter({ hasText: "再加两个测试" })).toHaveCount(0)
  expect(await team<string>(page, ".messages.at(-1).delivery")).toBe("deleted")
})

test("saving says how it ended and puts focus on the next step: the saved line", async ({ page }) => {
  await open(page, "ready", 10)
  await go(page, "我看过这些新增的文件")
  await page.keyboard.press("Space")
  await go(page, "新分支名")
  await page.keyboard.type("c3code/rate-limit")
  await go(page, "保存到新分支")
  await page.keyboard.press("Enter")
  const saved = page.locator("[data-saved='c3code/rate-limit']")
  await expect(saved).toBeFocused()
  await expect(page.locator("#live")).toContainText("已保存到本地分支 c3code/rate-limit。没有推送。")
  expect(await announced(page)).toContainEqual("已保存到本地分支 c3code/rate-limit。没有推送。")
})

test("a save that fails says why and puts focus back in the branch field", async ({ page }) => {
  await open(page, "save-failed", 10)
  await page.getByRole("checkbox", { name: "我看过这些新增的文件" }).check()
  const field = page.getByRole("textbox", { name: "新分支名" })
  await field.fill("main")
  await page.getByRole("button", { name: "保存到新分支" }).focus()
  await page.keyboard.press("Enter")
  await expect(field).toBeFocused()
  await expect(page.locator("#live")).toContainText("没有保存成功：")
  await expect(page.locator("#live")).toContainText("main")
})

test("big merged changes are drawn in parts; the rest is one key away and focus follows", async ({ page }) => {
  test.setTimeout(90_000)
  const errors = errorsOf(page)
  await open(page, "long", 0, 60_000)
  await expect(page.locator("[data-finish=ready]")).toBeVisible({ timeout: 30_000 })
  await go(page, "合并后的改动", { back: true })
  await page.keyboard.press("Enter")
  await expect(page.locator("#panel-title")).toBeFocused()
  const panel = page.locator("aside.panel")
  const files = panel.locator("details.diff")
  const more = panel.locator("[data-more]")

  // The first part only; the button says how many files and lines are not drawn yet. The
  // scene has 51 files: the 50 long ones and the tests task's one.
  const first = await files.count()
  expect(first).toBeGreaterThan(0)
  await expect(panel).not.toContainText("src/auth/generated-49.ts")
  await expect(more).toHaveText(new RegExp(`还有 ${51 - first} 个文件、[\\d,]+ 行没有显示`))

  // Each press draws the next part and puts focus on its first file.
  let drawn = first
  for (let parts = 0; (await more.count()) > 0; parts++) {
    expect(parts).toBeLessThan(51)
    await go(page, /^再显示 \d+ 个文件/)
    await page.keyboard.press("Enter")
    await expect(files).not.toHaveCount(drawn)
    await expect(files.nth(drawn).locator("summary")).toBeFocused()
    await visible(page)
    drawn = await files.count()
  }
  expect(drawn).toBe(51)
  await expect(panel).toContainText("src/auth/generated-49.ts")
  await expectNoPointer(page)
  expect(errors).toEqual([])
})
