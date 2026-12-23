import AxeBuilder from "@axe-core/playwright"
import { expect, type Page } from "@playwright/test"

export const TEAM = "login-limit"

/**
 * Opens a simulated scene. `delay` is the time per simulated step. `timeout` is for the long
 * scene, which builds 2,000 messages in the page (first load on a cold development server: ~7 s).
 */
export const open = async (page: Page, scene: string, delay = 0, timeout = 5_000) => {
  await page.addInitScript(() => {
    ;(window as { c3announced?: Array<string> }).c3announced = []
    ;(window as { c3pointer?: number }).c3pointer = 0
    addEventListener("pointerdown", (e) => e.isTrusted && ((window as { c3pointer?: number }).c3pointer! += 1), true)
  })
  await page.goto(`/?scene=${scene}&delay=${delay}`)
  await expect(page.locator("main")).toHaveAttribute("aria-busy", "false", { timeout })
}

export const errorsOf = (page: Page) => {
  const errors: Array<string> = []
  // Where it came from too: a message alone can be as short as "Error".
  page.on("pageerror", (e) => errors.push(`page: ${e.stack ?? e.message}`))
  page.on("console", (m) => {
    const { url, lineNumber, columnNumber } = m.location()
    if (m.type() === "error") errors.push(`console: ${m.text()} (${url}:${lineNumber}:${columnNumber})`)
  })
  return errors
}

/** The accessible name of the focused element, as a screen reader user would hear it. */
export const focused = (page: Page) =>
  page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null
    if (el === null) return ""
    const labelled = el.getAttribute("aria-labelledby")
    const byId = labelled === null ? null : document.getElementById(labelled)?.textContent
    const label = el.id === "" ? null : document.querySelector(`label[for="${CSS.escape(el.id)}"]`)?.textContent
    return (el.getAttribute("aria-label") ?? byId ?? label ?? el.textContent ?? "").trim()
  })

/**
 * Moves focus with Tab (or Shift+Tab) only, until the focused element's name matches.
 * Safari's default Tab skips buttons; its "every control" key is Option+Tab, so WebKit uses it.
 */
export const tabTo = async (page: Page, name: string | RegExp, { back = false, limit = 80 } = {}) => {
  const engine = page.context().browser()?.browserType().name()
  const key = `${engine === "webkit" ? "Alt+" : ""}${back ? "Shift+" : ""}Tab`
  for (let i = 0; i < limit; i++) {
    const now = await focused(page)
    if (typeof name === "string" ? now === name : name.test(now)) return
    await page.keyboard.press(key)
  }
  throw new Error(`could not reach "${String(name)}" with the keyboard; last focus: ${await focused(page)}`)
}

/** Fails if any real pointer event happened: the flow must be keyboard only. */
export const expectNoPointer = async (page: Page) =>
  expect(await page.evaluate(() => (window as { c3pointer?: number }).c3pointer)).toBe(0)

/** v0.1.2: a new task is done by one agent unless the user picks a team. */
export const pickTeam = (page: Page) => page.getByRole("radio", { name: "团队" }).check()

/** The key that moves to the next control in this engine (see tabTo). */
export const nextKey = (page: Page) => (page.context().browser()?.browserType().name() === "webkit" ? "Alt+Tab" : "Tab")

export const announced = (page: Page) =>
  page.evaluate(() => (window as { c3announced?: Array<string> }).c3announced ?? [])

export const axe = (page: Page) =>
  new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze()

/** Drives the simulated world in the page (development builds only). */
export const world = <A>(page: Page, f: string) =>
  page.evaluate((body) => {
    const hook = (window as unknown as { c3mock: { world: unknown; team: string } }).c3mock
    return new Function("world", "team", body)(hook.world, hook.team) as A
  }, f)

export const FORBIDDEN = ["已验证", "已确认全部退出", "没有遗留的进程"]

/**
 * Every word on the page that C3Code itself says: visible text, labels, titles,
 * placeholders and everything announced, leaving out quoted agent words.
 */
export const ownWords = (page: Page) =>
  page.evaluate(() => {
    const clone = document.body.cloneNode(true) as HTMLElement
    clone.querySelectorAll("[data-source=agent]").forEach((n) => n.remove())
    const attrs = [...clone.querySelectorAll("*")].flatMap((el) =>
      ["aria-label", "title", "placeholder", "alt"].map((a) => el.getAttribute(a) ?? ""),
    )
    const said = (window as { c3announced?: Array<string> }).c3announced ?? []
    return [clone.textContent ?? "", ...attrs, ...said].join("\n")
  })
