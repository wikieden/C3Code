/**
 * O2 on the real thing: the built interface under the server's own Content-Security-Policy, a
 * real C3Code server and a real ptyd, in Chromium and WebKit. Most tests open a terminal as the
 * simulated worker's themselves; the last one (O3) has the server start the worker's CLI in one.
 */
import { expect, test, type Page } from "@playwright/test"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { plan, task, World } from "../../server/test/harness.ts"
import { openTerminal, startTestPtyd, stopWorldPtyd, type TestPtyd } from "../../server/test/terminalWorld.ts"
import { errorsOf, focused } from "../e2e/helpers.ts"

const DIST = resolve(import.meta.dirname, "../dist")

let world: World | null = null
let ptyd: TestPtyd | null = null
let worker = ""
test.afterEach(async () => {
  await ptyd?.stop()
  ptyd = null
  if (world !== null) await stopWorldPtyd(world)
  await world?.cleanup()
  world = null
})

/** Signs the browser in with the user's session and opens the worker's terminal tab. */
const openTab = async (page: Page, w: World) => {
  const base = `http://127.0.0.1:${w.port}`
  await page
    .context()
    .addCookies([{ name: "c3code_session", value: w.userToken, url: base, httpOnly: true, sameSite: "Strict" }])
  await page.goto("about:blank")
  await page.goto(`${base}/#team=team`)
  await expect(page.locator("main")).toHaveAttribute("aria-busy", "false")
  const strip = page.locator(".strip")
  const fold = strip.locator("button.fold")
  if ((await fold.getAttribute("aria-expanded")) !== "true") await fold.click()
  await strip.getByRole("button", { name: /goal of api/ }).click()
  await page.getByRole("tab", { name: "终端" }).click()
}

const start = async (page: Page, file: string, args: ReadonlyArray<string> = []) => {
  const w = (world = new World({ plan: plan([task("api")]), behavior: { api: { hang: true } }, lifetimeMs: 120_000 }))
  await w.start({ webDir: DIST })
  await w.begin()
  const team = await w.untilTeam("the worker to run", (t) =>
    Object.values(t.agents).some((a) => a.role === "worker" && a.process === "running"),
  )
  worker = Object.values(team.agents).find((a) => a.role === "worker")!.id
  ptyd = await startTestPtyd(w)
  await openTerminal(w, ptyd, worker, file, args)
  await page.addInitScript(() => {
    const seen: Array<string> = []
    ;(window as { c3violations?: Array<string> }).c3violations = seen
    addEventListener("securitypolicyviolation", (e) => seen.push(`${e.violatedDirective} ${e.blockedURI} ${e.sample}`))
  })
  await openTab(page, w)
  await expect(page.locator("[data-terminal=live]")).toBeVisible()
  await input(page).focus()
  return w
}

const input = (page: Page) => page.getByRole("textbox", { name: "终端输入" })
const rows = (page: Page) => page.locator(".term .xterm-rows")
const violations = (page: Page) => page.evaluate(() => (window as { c3violations?: Array<string> }).c3violations)

test("a shell, in colour, with no violation of the page's rules", async ({ page }) => {
  const errors = errorsOf(page)
  await start(page, "/bin/sh")
  await page.keyboard.type(
    String.raw`printf '\033[31mred\033[0m \033[38;2;1;120;3mtrue\033[0m \033[48;2;20;30;140mback\033[0m \033[1mbold\033[0m\n'`,
  )
  await page.keyboard.press("Enter")
  const look = (text: string) =>
    rows(page)
      .locator("span", { hasText: new RegExp(`^${text}$`) })
      .first()
      .evaluate((el) => {
        const { color, backgroundColor, fontWeight } = getComputedStyle(el)
        return { color, backgroundColor, fontWeight }
      })
  const plain = await rows(page).evaluate((el) => getComputedStyle(el).color)
  expect((await look("red")).color).not.toBe(plain)
  expect((await look("true")).color).toBe("rgb(1, 120, 3)")
  expect((await look("back")).backgroundColor).toBe("rgb(20, 30, 140)")
  expect((await look("bold")).fontWeight).toBe("700")
  expect(await violations(page)).toEqual([])
  expect(errors).toEqual([])
})

test("a full-screen editor: Esc reaches it, it fills the panel, and the shell comes back after it", async ({
  page,
}) => {
  const w = await start(page, "/bin/sh")
  await page.keyboard.type("echo before; vi -u NONE -N note.txt")
  await page.keyboard.press("Enter")
  await expect(rows(page)).toContainText("note.txt")
  await page.keyboard.type("ihello from the panel")
  await page.keyboard.press("Escape")
  // Esc went to the editor: the panel is still open and typing is commands again.
  await expect(page.locator(".panel")).toBeVisible()
  await page.keyboard.type("yyp:set number")
  await page.keyboard.press("Enter")
  await expect(rows(page)).toContainText("2 hello from the panel")

  // A new size: the editor draws again, and its last line is the panel's last line.
  await page.setViewportSize({ width: 1320, height: 560 })
  const tildeRow = () =>
    rows(page).evaluate((el) => {
      const all = [...el.children].map((r) => (r.textContent ?? "").trimEnd())
      return { rows: all.length, lastTilde: all.findLastIndex((r) => r.startsWith("~")) }
    })
  await expect.poll(async () => (await tildeRow()).rows).toBeLessThan(30)
  await expect
    .poll(async () => {
      const { rows: n, lastTilde } = await tildeRow()
      return n - lastTilde
    })
    .toBe(2)

  await page.keyboard.type(":wq")
  await page.keyboard.press("Enter")
  await expect.poll(() => rows(page).innerText()).toMatch(/before/)
  expect(readFileSync(join(w.dir, "note.txt"), "utf8")).toBe("hello from the panel\nhello from the panel\n")
})

test("scrolling: back through a shell's output, and inside a full-screen program", async ({ page }) => {
  await start(page, "/bin/sh")
  await page.keyboard.type("i=1; while [ $i -le 300 ]; do echo line-$i-; i=$((i+1)); done; seq 1 500 > many.txt")
  await page.keyboard.press("Enter")
  await expect(rows(page)).toContainText("line-300-")
  const box = (await page.locator(".term").boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  // Chromium counts every wheel event here as one notch (three lines), whatever its distance.
  for (let i = 0; i < 120; i++) await page.mouse.wheel(0, -120)
  await expect(rows(page)).toContainText("line-1-")
  await expect(rows(page)).not.toContainText("line-300-")
  // The keyboard scrolls too, and typing goes back to the end.
  await page.keyboard.press("Shift+PageDown")
  await expect(rows(page)).not.toContainText("line-1-")
  await page.keyboard.type("less many.txt")
  await page.keyboard.press("Enter")
  await expect(rows(page)).toContainText("many.txt")
  const first = () => rows(page).evaluate((el) => Number(el.children[0]?.textContent?.trim()))
  await expect.poll(first).toBe(1)
  // In a full-screen program the wheel moves the program, not the shell's old output.
  for (let i = 0; i < 3; i++) await page.mouse.wheel(0, 120)
  await expect.poll(first).toBeGreaterThan(1)
  await page.keyboard.type("G")
  await expect(rows(page)).toContainText("500")
  await page.keyboard.type("q")
  await page.keyboard.type("echo back-$((3*3))")
  await page.keyboard.press("Enter")
  await expect(rows(page)).toContainText("back-9")
})

test("Korean and Japanese through an input method: no lost characters, no stray Enter", async ({
  page,
  browserName,
}) => {
  await start(page, "/bin/sh", ["-c", 'stty -echo; while IFS= read -r line; do echo "got [$line]"; done'])
  if (browserName === "chromium") {
    const cdp = await page.context().newCDPSession(page)
    const compose = async (steps: ReadonlyArray<string>, result: string) => {
      for (const text of steps) {
        await cdp.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length })
      }
      await cdp.send("Input.insertText", { text: result })
    }
    await compose(["ㅎ", "하", "한"], "한")
    await compose(["ㄱ", "구", "국"], "국")
    await page.keyboard.type(" ")
    await compose(["に", "にほ", "にほん", "日本"], "日本")
  } else {
    // WebKit has no way to drive its input method, so the events are sent as Safari sends
    // them: the Enter that accepts the text comes after compositionend, with key code 229.
    const compose = (steps: ReadonlyArray<string>) =>
      input(page).evaluate(async (el, list) => {
        const area = el as HTMLTextAreaElement
        const before = area.value
        const key = (code: number) =>
          area.dispatchEvent(new KeyboardEvent("keydown", { keyCode: code, bubbles: true, cancelable: true } as never))
        area.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" }))
        for (const text of list) {
          key(229)
          area.dispatchEvent(new CompositionEvent("compositionupdate", { bubbles: true, data: text }))
          area.value = before + text
          area.dispatchEvent(
            new InputEvent("input", {
              bubbles: true,
              data: text,
              inputType: "insertCompositionText",
              isComposing: true,
            }),
          )
          await new Promise((done) => setTimeout(done, 5))
        }
        area.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: list.at(-1)! }))
        key(229)
        await new Promise((done) => setTimeout(done, 50))
      }, steps)
    await compose(["ㅎ", "하", "한"])
    await compose(["ㄱ", "구", "국"])
    await page.keyboard.type(" ")
    await compose(["に", "にほ", "にほん", "日本"])
  }
  await page.waitForTimeout(300)
  await expect(rows(page)).not.toContainText("got")
  await page.keyboard.press("Enter")
  await expect(rows(page)).toContainText("got [한국 日本]")
})

test("a flood of output: the page stays usable and Ctrl+C stops it", async ({ page }) => {
  test.setTimeout(90_000)
  await start(page, "/bin/sh")
  await page.keyboard.type("yes 'a long line of output that repeats again and again'")
  await page.keyboard.press("Enter")
  await expect(rows(page)).toContainText("repeats again")
  // The page still draws and takes clicks while the output runs.
  const worst = await page.evaluate(async () => {
    let longest = 0
    let last = performance.now()
    const end = last + 4000
    while (last < end) {
      await new Promise((done) => requestAnimationFrame(done))
      const now = performance.now()
      longest = Math.max(longest, now - last)
      last = now
    }
    return longest
  })
  expect(worst).toBeLessThan(1000)
  await page.keyboard.press("Control+c")
  await page.keyboard.type("echo stopped-$((6*7))")
  await page.keyboard.press("Enter")
  await expect(rows(page)).toContainText("stopped-42", { timeout: 20_000 })
})

test("the terminal outlives a server restart, and nothing is opened again after ptyd stops", async ({ page }) => {
  const w = await start(page, "/bin/sh")
  await page.keyboard.type("x=kept; echo first-$((1+1))")
  await page.keyboard.press("Enter")
  await expect(rows(page)).toContainText("first-2")
  const launchId = (await w.team()).agents[worker]!.launchId

  await w.killServer()
  await expect(page.locator("[data-terminal=live]")).toHaveCount(0)
  await w.start({ webDir: DIST })
  // The restart ended the session; the user opens C3Code again.
  expect((await w.team()).agents[worker]!.launchId).toBe(launchId)
  await openTab(page, w)
  await expect(page.locator("[data-terminal=live]")).toBeVisible()
  await expect(rows(page)).toContainText("first-2")
  await input(page).focus()
  await page.keyboard.type("echo $x-$((2+2))")
  await page.keyboard.press("Enter")
  await expect(rows(page)).toContainText("kept-4")

  process.kill(ptyd!.pid, "SIGKILL")
  await expect(page.locator("[data-terminal=disconnected]")).toContainText("C3Code 没有重新打开它")
  await page.waitForTimeout(1500)
  await expect(page.locator("[data-terminal=disconnected]")).toBeVisible()
  // The keys are the page's again.
  expect(await focused(page)).toBe("终端输入")
  await page.keyboard.press("Escape")
  await expect(page.locator(".panel")).toHaveCount(0)
})

test("O3: a chat lead with a worker in a terminal: the worker's own CLI shows in its tab and takes typing", async ({
  page,
}) => {
  const fake = {
    command: process.execPath,
    args: [resolve(import.meta.dirname, "../../server/test/fixtures/fake-terminal-cli.mjs")],
  }
  const terminalTask = {
    taskId: "api",
    goal: "goal of api",
    scope: ["src/api"],
    doneWhen: "api works",
    provider: "claude" as const,
  }
  const w = (world = new World({ plan: plan([terminalTask]), lifetimeMs: 120_000 }))
  const log = join(w.dir, "cli.jsonl")
  await w.start({
    webDir: DIST,
    extraProviders: { claude: fake },
    terminal: { workers: { claude: fake } },
    providerEnv: { claude: { FAKE_CLI_LOG: log } },
  })
  await w.begin()
  const team = await w.untilTeam("the worker to run", (t) => t.agents["w-api"]?.process === "running")
  expect(team.agents["w-api"]?.runtime).toBe("terminal")
  expect(team.agents.lead?.runtime).toBe("chat")
  await openTab(page, w)
  await expect(page.locator("[data-terminal=live]")).toBeVisible()
  await expect(rows(page)).toContainText("thinking")
  await input(page).focus()
  await page.keyboard.type("hello")
  const typed = () =>
    existsSync(log)
      ? readFileSync(log, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l) as { event: string; data?: string })
          .filter((e) => e.event === "input")
          .map((e) => e.data)
          .join("")
      : ""
  await expect.poll(typed).toBe("hello")
  // Its Process tab does not claim the chat runtime's approvals: C3Code approves nothing here.
  await page.getByRole("tab", { name: "进程" }).click()
  const body = page.getByRole("tabpanel")
  await expect(body.locator("[data-gate]")).toHaveAttribute("data-gate", "terminal")
  await expect(body).toContainText("hook 没有装好，所以 C3Code 不能审批它的命令和改动")
  await expect(body).not.toContainText("都先问你")
  await expect(body).not.toContainText("会询问")
})

test("O5-3: the user chooses a terminal for a worker on the plan card; chat stays the default", async ({ page }) => {
  const fake = {
    command: process.execPath,
    args: [resolve(import.meta.dirname, "../../server/test/fixtures/fake-terminal-cli.mjs")],
  }
  const tasks = [
    { taskId: "api", goal: "goal of api", scope: ["src/api"], doneWhen: "it works", provider: "claude" as const },
    { taskId: "web", goal: "goal of web", scope: ["src/web"], doneWhen: "it works", provider: "sim-a" as const },
  ]
  const w = (world = new World({ plan: plan(tasks), lifetimeMs: 120_000 }))
  const log = join(w.dir, "cli.jsonl")
  await w.start({
    webDir: DIST,
    extraProviders: { claude: fake },
    // Since O5-3 a program only makes a terminal possible; nothing runs in one unless chosen.
    terminal: { programs: { claude: fake } },
    providerEnv: { claude: { FAKE_CLI_LOG: log } },
  })
  await w.user({ _tag: "CreateTeam", goal: "build the thing", lead: "sim-a" })
  await w.untilTeam("the plan", (t) => t.pending !== null)
  const base = `http://127.0.0.1:${w.port}`
  await page
    .context()
    .addCookies([{ name: "c3code_session", value: w.userToken, url: base, httpOnly: true, sameSite: "Strict" }])
  const errors = errorsOf(page)
  await page.goto(`${base}/#team=team`)
  const card = page.locator("[data-plan]")
  await expect(card.locator("select[data-runtime=api]")).toHaveValue("chat")
  // sim-a has no terminal program on this server, so its task offers no choice.
  await expect(card.locator("select[data-runtime=web]")).toHaveCount(0)
  await expect(card.locator("[data-notice=terminal-workers]")).toHaveCount(0)
  await card.locator("select[data-runtime=api]").selectOption("terminal")
  await expect(card.locator("[data-notice=terminal-workers]")).toHaveCount(1)
  await card.locator("footer .btn.primary").click()
  const team = await w.untilTeam(
    "both workers to run",
    (t) => t.agents["w-api"]?.process === "running" && t.agents["w-web"]?.process === "running",
  )
  expect(team.approved?.inTerminal).toEqual({ tasks: ["api"], reviewer: false })
  expect([team.agents["w-api"]?.runtime, team.agents["w-web"]?.runtime]).toEqual(["terminal", "chat"])
  expect(errors).toEqual([])
})

test("O7: the hook is installed and removed from the page, in the settings the CLI uses", async ({ page }) => {
  const fake = {
    command: process.execPath,
    args: [resolve(import.meta.dirname, "../../server/test/fixtures/fake-terminal-cli.mjs")],
  }
  const w = (world = new World({ plan: plan([task("api")]), lifetimeMs: 120_000 }))
  const settings = join(w.dir, "claude-config", "settings.json")
  const mine = '{\n  "model": "opus"\n}\n'
  mkdirSync(join(w.dir, "claude-config"))
  writeFileSync(settings, mine)
  await w.start({ webDir: DIST, terminal: { programs: { claude: fake } } })
  const base = `http://127.0.0.1:${w.port}`
  await page
    .context()
    .addCookies([{ name: "c3code_session", value: w.userToken, url: base, httpOnly: true, sameSite: "Strict" }])
  const errors = errorsOf(page)
  await page.goto(base)
  const dialog = page.getByRole("dialog")
  await page.getByRole("button", { name: "安装 Claude 的 hook" }).click()
  await expect(dialog).toContainText(settings)
  await expect(dialog).toContainText(join(w.dir, "c3code", "agent-hooks", "hook.sh"))
  expect(readFileSync(settings, "utf8")).toBe(mine)
  await dialog.getByRole("button", { name: "安装" }).click()
  await expect(dialog).toContainText("hook 已安装")
  expect(readFileSync(settings, "utf8")).toContain("agent-hooks/hook.sh")
  await dialog.getByRole("button", { name: "关闭" }).click()
  await page.getByRole("button", { name: "卸载 Claude 的 hook" }).click()
  await dialog.getByRole("button", { name: "卸载" }).click()
  await expect(dialog).toContainText("已经从 Claude 的设置里去掉")
  expect(readFileSync(settings, "utf8")).toBe(mine)
  expect(errors).toEqual([])
})
