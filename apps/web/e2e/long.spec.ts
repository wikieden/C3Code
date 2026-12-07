import { expect, test } from "@playwright/test"
import { open } from "./helpers.ts"

/**
 * M7 plan criterion 12, measured only: 2,000 messages and 5,000 changed lines (the "long"
 * scene). It has no pass line, so it runs only with MEASURE=1 and prints the numbers:
 *
 *   MEASURE=1 pnpm exec playwright test e2e/long.spec.ts
 */
test.skip(process.env.MEASURE !== "1", "measurement only: set MEASURE=1")

const LAST = "第 2000 条消息"

const median = (xs: ReadonlyArray<number>) => {
  const s = xs.toSorted((a, b) => a - b)
  return s[Math.floor(s.length / 2)]!
}
const p95 = (xs: ReadonlyArray<number>) => {
  const s = xs.toSorted((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.floor(s.length * 0.95))]!
}
const ms = (x: number) => `${Math.round(x)} ms`

test("long conversation: open, typing, merged changes", async ({ page }, info) => {
  test.setTimeout(180_000)
  const lines: Array<string> = []

  // Opening: from navigation to the last message on screen. The scene is built in the page
  // (2,000 commands through the server's decide/evolve), so this includes building it.
  const start = Date.now()
  await open(page, "long")
  await expect(page.getByText(LAST, { exact: false }).last()).toBeVisible({ timeout: 60_000 })
  lines.push(`load the page with the scene built in it: ${ms(Date.now() - start)}`)

  // Opening the task from the task list: away to another team, then back, 5 times.
  const current = page.locator("nav button[aria-current=page]")
  const name = (await current.textContent()) ?? ""
  const opens: Array<number> = []
  for (let i = 0; i < 5; i++) {
    await page.locator("nav button:not([aria-current])").filter({ hasNotText: "新任务" }).first().click()
    await expect(page.getByText(LAST, { exact: false })).toHaveCount(0)
    const t = Date.now()
    await page.locator("nav button").filter({ hasText: name }).first().click()
    await expect(page.getByText(LAST, { exact: false }).last()).toBeVisible({ timeout: 30_000 })
    opens.push(Date.now() - t)
  }
  lines.push(`open the task from the list: median ${ms(median(opens))}, max ${ms(Math.max(...opens))}`)

  // Typing: from keydown to the next frame after the box shows the character, measured in
  // the page, for the 36 keys that have a keydown.
  const box = page.getByRole("textbox").first()
  await box.focus()
  await page.evaluate(() => {
    const w = window as unknown as { c3keys: Array<number> }
    w.c3keys = []
    let down = 0
    addEventListener("keydown", () => (down = performance.now()), true)
    addEventListener(
      "input",
      () => {
        // Characters typed as text (the Chinese ones) have no keydown: they are not timed.
        const at = down
        down = 0
        if (at > 0) requestAnimationFrame(() => setTimeout(() => w.c3keys.push(performance.now() - at), 0))
      },
      true,
    )
  })
  await page.keyboard.type("把限制的窗口和次数写进配置文件，然后补上测试。abcdefghijklmnopqrstuvwxyz0123456789", {
    delay: 60,
  })
  await page.waitForTimeout(300)
  const keys = await page.evaluate(() => (window as unknown as { c3keys: Array<number> }).c3keys)
  lines.push(
    `typing (${keys.length} keys, keydown to next frame): median ${ms(median(keys))}, p95 ${ms(p95(keys))}, max ${ms(Math.max(...keys))}`,
  )
  await box.fill("")

  // The merged changes: 50 files, 5,000 lines, from the press to the last file on screen.
  const merged = page.getByRole("button", { name: "合并后的改动" })
  const panels: Array<number> = []
  for (let i = 0; i < 3; i++) {
    const t = Date.now()
    await merged.click()
    await expect(page.locator("aside.panel")).toContainText("src/auth/generated-49.ts", { timeout: 30_000 })
    panels.push(Date.now() - t)
    await page.keyboard.press("Escape")
    await expect(page.locator("aside.panel")).toHaveCount(0)
  }
  lines.push(`merged changes panel: ${panels.map(ms).join(", ")}`)

  const report = `[${info.project.name}]\n${lines.join("\n")}`
  console.log(report)
  await info.attach("measurement", { body: report, contentType: "text/plain" })
})
