import { expect, test } from "@playwright/test"

test("needs scene renders without errors", async ({ page }) => {
  const errors: Array<string> = []
  page.on("pageerror", (e) => errors.push(e.message))
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()))
  await page.goto("/?scene=needs&delay=0")
  await expect(page.locator("#tray-heading")).toBeVisible()
  await page.screenshot({ path: `../../work/m7-e2e/shots/smoke-${test.info().project.name}.png`, fullPage: false })
  expect(errors).toEqual([])
})
