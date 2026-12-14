/**
 * O2: the "Terminal" tab on a simulated terminal. The real one, under the server's own page
 * rules, is in e2e-server/terminal.spec.ts.
 */
import { expect, test, type Page } from "@playwright/test"
import { announced, axe, errorsOf, focused, open, tabTo, world } from "./helpers.ts"

const TERMINAL = `world.terminals.get(team + "/w-backend")`
/** What the program received, with control characters written out. */
const typed = async (page: Page) =>
  JSON.stringify(await world<string>(page, `return ${TERMINAL}.typed.join("")`)).slice(1, -1)
const print = (page: Page, text: string) => world(page, `${TERMINAL}.print(${JSON.stringify(text)})`)
const input = (page: Page) => page.getByRole("textbox", { name: "终端输入" })
/** The rows as drawn. They are hidden from the screen reader, which has its own copy. */
const rows = (page: Page) => page.locator(".term .xterm-rows")

const openAgent = (page: Page) =>
  page
    .locator(".strip")
    .getByRole("button", { name: /在登录接口加上速率限制（Claude）/ })
    .click()

const openTab = async (page: Page, scene = "terminal") => {
  await open(page, scene)
  await openAgent(page)
  await page.getByRole("tab", { name: "终端" }).click()
}

const openTerminal = async (page: Page) => {
  await openTab(page)
  await expect(page.locator("[data-terminal=live]")).toBeVisible()
  await input(page).focus()
}

test("the conversation is first; an agent without a terminal says so", async ({ page }) => {
  const errors = errorsOf(page)
  await openTab(page, "working")
  await expect(page.locator(".panel")).toContainText("这个 agent 在对话里运行，没有终端。")
  expect(await page.locator(".xterm").count()).toBe(0)
  expect(errors).toEqual([])
})

test("shows output, takes typing, and tells the program its size", async ({ page }) => {
  const errors = errorsOf(page)
  await openTerminal(page)
  await expect(rows(page)).toContainText("reading src/auth/login.ts")
  await page.keyboard.type("echo hi")
  await page.keyboard.press("Enter")
  await expect.poll(() => typed(page)).toBe("echo hi\\r")
  await expect(rows(page)).toContainText("echo hi")

  const size = () => world<string>(page, `return ${TERMINAL}.sizes.at(-1)`)
  await expect.poll(async () => Number((await size()).split("x")[0])).toBeGreaterThanOrEqual(80)
  const before = await size()
  await page.setViewportSize({ width: 1000, height: 600 })
  await expect.poll(size).not.toBe(before)
  // Every row fits: nothing is cut off at the bottom or the right.
  await expect
    .poll(() =>
      page.evaluate(() => {
        const box = document.querySelector(".term")!.getBoundingClientRect()
        const screen = document.querySelector(".term .xterm-screen")!.getBoundingClientRect()
        return screen.bottom <= box.bottom + 1 && screen.right <= box.right + 1 && box.bottom <= innerHeight
      }),
    )
    .toBe(true)
  expect(errors).toEqual([])
})

test("Esc and Tab reach the program; Shift+Esc leaves, and then Esc closes the panel", async ({ page }) => {
  await openTerminal(page)
  await page.keyboard.press("Escape")
  await page.keyboard.press("Tab")
  await page.keyboard.press("Shift+Tab")
  // Shift+Tab goes to the program only: it must not take focus away as well.
  expect(await focused(page)).toBe("终端输入")
  await page.keyboard.press("Control+c")
  await expect.poll(() => typed(page)).toBe("\\u001b\\t\\u001b[Z\\u0003")
  await expect(page.locator(".panel")).toBeVisible()
  expect(await focused(page)).toBe("终端输入")

  await page.keyboard.press("Shift+Escape")
  expect(await focused(page)).toBe("终端")
  expect(await typed(page)).toBe("\\u001b\\t\\u001b[Z\\u0003")
  await expect(page.locator(".panel")).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(page.locator(".panel")).toHaveCount(0)
})

test("the keyboard alone reaches the terminal, and the way out is described to it", async ({ page }) => {
  await openTerminal(page)
  await page.keyboard.press("Shift+Escape")
  await tabTo(page, "终端输入")
  const description = await input(page).evaluate(
    (el) => document.getElementById(el.getAttribute("aria-describedby") ?? "")?.textContent,
  )
  expect(description).toContain("Shift+Esc")
  await expect(page.getByText(description!)).toBeVisible()
})

test("a program that ended gives the keys back to the page", async ({ page }) => {
  await openTerminal(page)
  await world(page, `${TERMINAL}.finish(3, null)`)
  await expect(page.locator("[data-terminal=exited]")).toHaveText("终端里的程序已结束（退出码 3）。")
  await expect(rows(page)).toContainText("reading src/auth/login.ts")
  expect(await announced(page)).toContain("终端里的程序已结束（退出码 3）。")
  await page.keyboard.press("Escape")
  await expect(page.locator(".panel")).toHaveCount(0)
})

test("continues after a lost connection; says when ptyd stopped", async ({ page }) => {
  await openTerminal(page)
  await world(page, `${TERMINAL}.disconnect()`)
  await expect(page.locator("[data-terminal=reconnecting]")).toBeVisible()
  await print(page, "while away\r\n")
  await expect(page.locator("[data-terminal=live]")).toBeVisible()
  await expect(rows(page)).toContainText("while away")
  expect((await rows(page).innerText()).split("reading src/auth").length).toBe(2)

  await world(page, `${TERMINAL}.stopPtyd()`)
  await expect(page.locator("[data-terminal=disconnected]")).toBeVisible()
  await page.keyboard.type("x")
  expect(await typed(page)).toBe("")
})

test("says when typed text may not have arrived, and does not send it again", async ({ page }) => {
  await openTerminal(page)
  await world(page, `${TERMINAL}.failWrites = 1`)
  await page.keyboard.press("a")
  await expect(page.locator(".panel .note")).toContainText("可能没有送到")
  await page.keyboard.press("b")
  await expect(page.locator(".panel .note")).toHaveCount(0)
  await expect.poll(() => typed(page)).toBe("b")
})

test("the screen never answers a program's questions, old or new: ptyd does (O3)", async ({ page }) => {
  await open(page, "terminal")
  await print(page, "\u001b[6n\u001b[c")
  await openAgent(page)
  await page.getByRole("tab", { name: "终端" }).click()
  await expect(page.locator("[data-terminal=live]")).toBeVisible()
  await world(page, `${TERMINAL}.echo = false`)
  // Status, cursor, terminal kind and version, a mode, a setting, and colours.
  await print(
    page,
    "\u001b[5n\u001b[6n\u001b[>c\u001b[>q\u001b[?2004$p\u001bP$qm\u001b\\\u001b]11;?\u0007\u001b]4;1;?\u0007",
  )
  // Typing still goes through, after all of it.
  await input(page).focus()
  await page.keyboard.type("z")
  await expect.poll(() => typed(page)).toBe("z")
})

test("modes set in output that was dropped are set again on the screen (O3)", async ({ page }) => {
  await open(page, "terminal")
  // The program turned bracketed paste on long ago; ptyd no longer has that output.
  await world(
    page,
    `const t = ${TERMINAL}; t.print("\\u001b[?2004h" + "x".repeat(50)); t.forget(t.kept.length - 20); t.modes = { privateModes: { "2004": true }, keypad: false }; t.echo = false`,
  )
  await openAgent(page)
  await page.getByRole("tab", { name: "终端" }).click()
  await expect(page.locator("[data-terminal=live]")).toBeVisible()
  await input(page).evaluate((el) => {
    const data = new DataTransfer()
    data.setData("text/plain", "hi")
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }))
  })
  await expect.poll(() => typed(page)).toBe("\\u001b[200~hi\\u001b[201~")
})

test("output cannot open links, change the page or leave the terminal", async ({ page, context }) => {
  await openTerminal(page)
  const title = await page.title()
  const url = page.url()
  await print(
    page,
    "\r\n\u001b]0;evil title\u0007\u001b]52;c;ZXZpbA==\u0007\u001b]8;;https://example.com/\u0007click here\u001b]8;;\u0007 <img src=x onerror=alert(1)>\r\n",
  )
  await expect(rows(page)).toContainText("<img src=x onerror=alert(1)>")
  expect(await page.locator(".term img").count()).toBe(0)
  const dialogs: Array<string> = []
  page.on("dialog", (d) => {
    dialogs.push(d.message())
    void d.dismiss()
  })
  const at = await rows(page).evaluate((el) => {
    // Spaces are drawn as no-break spaces.
    const row = [...el.children].find((r) => /click.here/.test(r.textContent ?? ""))!.getBoundingClientRect()
    return { x: row.x + 20, y: row.y + row.height / 2 }
  })
  await page.mouse.move(at.x, at.y)
  await page.mouse.click(at.x, at.y)
  await page.waitForTimeout(200)
  expect(dialogs).toEqual([])
  expect(context.pages()).toHaveLength(1)
  expect(await page.title()).toBe(title)
  expect(page.url()).toBe(url)
})

test("pasted text cannot end the paste by itself", async ({ page }) => {
  await openTerminal(page)
  await print(page, "\u001b[?2004h")
  await world(page, `${TERMINAL}.echo = false`)
  await input(page).evaluate((el) => {
    const data = new DataTransfer()
    data.setData("text/plain", "safe\u001b[201~\nevil\n")
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }))
  })
  await expect.poll(() => typed(page)).toBe("\\u001b[200~safe[201~\\revil\\r\\u001b[201~")
})

test("lost output: the screen is cleared and the program asked to draw again", async ({ page }) => {
  await openTerminal(page)
  await world(page, `${TERMINAL}.disconnect()`)
  await world(page, `const t = ${TERMINAL}; t.print("gap".repeat(100)); t.forget(340); t.print("\\r\\nnew drawing")`)
  await world(page, `${TERMINAL}.sizes.length = 0`)
  await expect(rows(page)).toContainText("new drawing")
  await expect(rows(page)).not.toContainText("reading src/auth")
  const sizes = () => world<ReadonlyArray<string>>(page, `return [...${TERMINAL}.sizes]`)
  await expect.poll(async () => (await sizes()).length).toBeGreaterThanOrEqual(3)
  const last = (await sizes()).slice(-2).map((s) => s.split("x").map(Number))
  expect(last[0]![1]).toBe(last[1]![1]! - 1)
})

test("heavy output does not freeze the page", async ({ page }) => {
  test.setTimeout(60_000)
  await openTerminal(page)
  const longest = await page.evaluate(async () => {
    const hook = (window as unknown as { c3mock: { world: { terminals: Map<string, unknown> }; team: string } }).c3mock
    const terminal = hook.world.terminals.get(`${hook.team}/w-backend`) as { print: (data: string) => void }
    const line = `${"x".repeat(70)}\r\n`
    let worst = 0
    let last = performance.now()
    const end = last + 3000
    while (performance.now() < end) {
      terminal.print(line.repeat(200))
      await new Promise((done) => setTimeout(done, 0))
      const now = performance.now()
      worst = Math.max(worst, now - last)
      last = now
    }
    terminal.print("the end")
    return worst
  })
  await expect(rows(page)).toContainText("the end", { timeout: 20_000 })
  expect(longest).toBeLessThan(500)
  await page.keyboard.type("still here")
  await expect.poll(() => typed(page)).toBe("still here")
})

for (const scheme of ["light", "dark"] as const) {
  test(`no axe violations, ${scheme}`, async ({ page, browserName }) => {
    await page.emulateMedia({ colorScheme: scheme })
    await openTerminal(page)
    const result = await axe(page)
    expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([])
    if (browserName === "chromium") {
      await page.screenshot({ path: `../../work/m7-e2e/shots/${scheme}-terminal-tab.png` })
    }
  })
}

test("fits a phone width without scrolling sideways", async ({ page }) => {
  await openTab(page)
  await page.setViewportSize({ width: 375, height: 812 })
  await expect(page.locator("[data-terminal=live]")).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})
