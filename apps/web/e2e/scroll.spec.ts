import { expect, test, type Page } from "@playwright/test"
import { CHECKED_SCENES } from "../fixtures/scenes.ts"
import { open } from "./helpers.ts"

/**
 * Only parts of the window scroll, never the page. Text for screen readers (`.sr`) is placed
 * absolutely: inside a scrolling part that does not contain it, it makes the page itself taller,
 * and scrolling past the end of a conversation then pushes the whole window up.
 */
/** The desktop app's smallest height, 480, less its title bar. */
const SMALL = { width: 1200, height: 452 }

const overflow = (page: Page) =>
  page.evaluate(() => {
    const el = document.scrollingElement!
    return { tall: el.scrollHeight - innerHeight, wide: el.scrollWidth - innerWidth }
  })

for (const scene of CHECKED_SCENES)
  test(`the page itself never scrolls: ${scene}`, async ({ page }) => {
    await page.setViewportSize(SMALL)
    await open(page, scene)
    expect(await overflow(page)).toEqual({ tall: 0, wide: 0 })
  })

test("scrolling past the end of a conversation leaves the window in place", async ({ page }) => {
  await page.setViewportSize(SMALL)
  await open(page, "conflict-left-twice")
  const box = await page.locator("#scroll").boundingBox()
  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2)
  for (let i = 0; i < 6; i++) await page.mouse.wheel(0, 4_000)
  const scroll = page.locator("#scroll")
  await expect.poll(() => scroll.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(2)
  await page.mouse.wheel(0, 4_000)
  // Reads the place after the wheel has had time to move the page, had it been able to.
  await page.waitForTimeout(300)
  expect(await page.evaluate(() => scrollY)).toBe(0)
  await expect(page.locator(".top")).toBeInViewport({ ratio: 1 })
})
