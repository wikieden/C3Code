/**
 * Criteria 6 and 7: every scene, light and dark, passes axe (WCAG 2.1 A and AA), and the
 * layout holds at a phone width and a short window. Screenshots go to work/m7-e2e/shots.
 */
import { expect, test } from "@playwright/test"
import { CHECKED_SCENES } from "../fixtures/scenes.ts"
import { axe, errorsOf, open } from "./helpers.ts"

const SHOTS = "../../work/m7-e2e/shots"

for (const scheme of ["light", "dark"] as const) {
  test.describe(`${scheme}`, () => {
    test.use({ colorScheme: scheme })
    for (const scene of CHECKED_SCENES) {
      test(`${scene}: no axe violations`, async ({ page, browserName }) => {
        const errors = errorsOf(page)
        await open(page, scene)
        const result = await axe(page)
        expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual(
          [],
        )
        const dark = await page.evaluate(() => {
          const [r, g, b] = getComputedStyle(document.body).backgroundColor.match(/\d+/g)!.map(Number)
          return (0.2126 * r! + 0.7152 * g! + 0.0722 * b!) / 255 < 0.35
        })
        expect(dark).toBe(scheme === "dark")
        if (browserName === "chromium") await page.screenshot({ path: `${SHOTS}/${scheme}-${scene}.png` })
        expect(errors).toEqual([])
      })
    }
  })
}

const SIZES = [
  { width: 375, height: 812 },
  { width: 1320, height: 560 },
  { width: 1320, height: 860 },
]

for (const scene of ["needs", "conflict", "ready"] as const) {
  for (const size of SIZES) {
    for (const strip of ["open", "closed"] as const) {
      layout(scene, size, strip)
    }
  }
}

function layout(scene: string, size: (typeof SIZES)[number], strip: "open" | "closed") {
  test(`layout ${scene} ${size.width}x${size.height}, team strip ${strip}`, async ({ page, browserName }) => {
    const errors = errorsOf(page)
    await page.setViewportSize(size)
    await open(page, scene)
    const toggle = page.locator(".striphead button.fold")
    if (await toggle.isVisible()) {
      const isOpen = (await toggle.getAttribute("aria-expanded")) === "true"
      if (isOpen !== (strip === "open")) await toggle.click()
    }
    // Nothing scrolls sideways, and the message box and the first item stay on screen.
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await expect(page.getByRole("textbox", { name: "给主 agent 的消息" })).toBeInViewport()
    if (scene !== "ready") await expect(page.locator("#tray-heading")).toBeInViewport()
    if (browserName === "chromium")
      await page.screenshot({ path: `${SHOTS}/layout-${scene}-${size.width}x${size.height}-${strip}.png` })
    expect(errors).toEqual([])
  })
}
