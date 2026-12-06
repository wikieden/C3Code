/**
 * Criteria 2 and 3: new items never take focus or typing away, and an input method's Enter
 * never sends.
 */
import { expect, test, type Page } from "@playwright/test"
import { announced, errorsOf, open, world } from "./helpers.ts"

const box = (page: Page) => page.getByRole("textbox", { name: "给主 agent 的消息" })

test("a new item arrives while the user types: focus, text, caret and scroll stay", async ({ page }) => {
  const errors = errorsOf(page)
  await open(page, "working", 10)
  await expect(page.locator("#tray")).toHaveCount(0)
  await box(page).focus()
  await page.keyboard.type("先别改错误信息的文案，")
  await page.keyboard.press("ArrowLeft")
  await page.keyboard.press("ArrowLeft")
  const before = await page.evaluate(() => {
    const t = document.activeElement as HTMLTextAreaElement
    return {
      value: t.value,
      start: t.selectionStart,
      end: t.selectionEnd,
      scroll: document.querySelector(".stream")?.parentElement?.scrollTop ?? 0,
    }
  })

  // The worker asks for an approval: one new item.
  await world(page, "world.release(team, 'w-backend')")
  await expect(page.locator("#tray")).toContainText("第 1 项，共 1 项")

  const after = await page.evaluate(() => {
    const t = document.activeElement as HTMLTextAreaElement
    return {
      value: t.value,
      start: t.selectionStart,
      end: t.selectionEnd,
      scroll: document.querySelector(".stream")?.parentElement?.scrollTop ?? 0,
    }
  })
  expect(after).toEqual(before)
  await expect(box(page)).toBeFocused()
  await page.keyboard.type("谢谢")
  await expect(box(page)).toHaveValue("先别改错误信息的文谢谢案，")
  await expect.poll(() => announced(page)).toContainEqual(expect.stringContaining("新的待处理事项"))
  expect(errors).toEqual([])
})

test("after handling an item, focus goes to the next item's heading, not its button", async ({ page }) => {
  await open(page, "needs")
  await page.getByRole("button", { name: "批准一次" }).focus()
  await page.keyboard.press("Enter")
  await expect(page.locator("#tray-heading")).toBeFocused()
  await expect(page.locator("#tray")).toContainText("第 1 项，共 1 项")
  // A second Enter on the heading does nothing.
  await page.keyboard.press("Enter")
  await expect(page.locator("#tray")).toContainText("第 1 项，共 1 项")
  await expect.poll(() => announced(page)).toContainEqual("已处理。还有 1 项。")
})

/** Enter during composition, and Safari's order (compositionend, then keydown 229). */
const composeAndEnter = (page: Page) =>
  page.evaluate(() => {
    const t = document.activeElement as HTMLTextAreaElement
    const key = (init: KeyboardEventInit, keyCode: number) => {
      const e = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...init })
      Object.defineProperty(e, "keyCode", { get: () => keyCode })
      t.dispatchEvent(e)
    }
    t.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" }))
    key({ isComposing: true }, 229)
    t.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "限制" }))
    key({ isComposing: false }, 229)
    key({ isComposing: false }, 13)
  })

test("Enter that confirms an input method's choice does not send", async ({ page }) => {
  await open(page, "needs")
  await box(page).focus()
  await page.keyboard.type("速率")
  await composeAndEnter(page)
  await expect(box(page)).toHaveValue("速率")
  await expect(page.locator("[data-delivery]")).toHaveCount(0)

  // A plain Enter later sends, so the guard is not simply blocking everything.
  await page.waitForTimeout(60)
  await page.keyboard.press("Enter")
  await expect(box(page)).toHaveValue("")
})

test("a real input-method composition in Chromium: Enter commits, does not send", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "the composition protocol is Chromium's")
  await open(page, "needs")
  await box(page).focus()
  const cdp = await page.context().newCDPSession(page)
  await cdp.send("Input.imeSetComposition", { text: "su", selectionStart: 2, selectionEnd: 2 })
  await cdp.send("Input.dispatchKeyEvent", {
    type: "rawKeyDown",
    key: "Enter",
    code: "Enter",
    windowsVirtualKeyCode: 229,
  })
  await cdp.send("Input.insertText", { text: "速率" })
  await expect(box(page)).toHaveValue("速率")
  await expect(page.locator("[data-delivery]")).toHaveCount(0)
})

test("the hands-on checklist's timer (&arrive=) brings an approval in", async ({ page }) => {
  await open(page, "working&arrive=1")
  await expect(page.locator("#tray")).toHaveCount(0)
  await expect(page.locator("#tray")).toContainText("第 1 项，共 1 项", { timeout: 5_000 })
})
