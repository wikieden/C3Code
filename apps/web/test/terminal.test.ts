/**
 * O2: the parts of the terminal view that need no browser: typing in order, pasted text,
 * continuing after a lost connection, and the build step that keeps xterm.js inside the
 * page's Content-Security-Policy.
 */
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { describe, expect, it } from "vitest"
import { TERMINAL_WRITE_MAX, type TerminalFrame } from "@c3code/contracts"
import { rewriteXterm } from "../build/xtermCsp.ts"
import { MockTerminal } from "../fixtures/terminal.ts"
import type { Backend, CommandOutcome } from "../src/data/backend.ts"
import { RETRY_MS, TerminalFeed, type TerminalStatus } from "../src/terminal/feed.ts"
import { cleanPaste, InputQueue } from "../src/terminal/input.ts"

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms))
const until = async (check: () => boolean) => {
  for (let i = 0; i < 400 && !check(); i++) await pause(10)
  expect(check()).toBe(true)
}

describe("typing", () => {
  it("sends one request at a time, in order, and joins what waits", async () => {
    const sent: Array<string> = []
    const answers: Array<(outcome: CommandOutcome) => void> = []
    const queue = new InputQueue(
      (data) => {
        sent.push(data)
        return new Promise((done) => answers.push(done))
      },
      () => {},
    )
    for (const key of "abcde") queue.push(key)
    expect(sent).toEqual(["a"])
    answers[0]!({ ok: true, result: null })
    await pause(0)
    expect(sent).toEqual(["a", "bcde"])
  })

  it("splits long input without halving a character", async () => {
    const sent: Array<string> = []
    const queue = new InputQueue(
      async (data) => {
        sent.push(data)
        return { ok: true, result: null }
      },
      () => {},
    )
    const long = `${"a".repeat(TERMINAL_WRITE_MAX - 1)}😀${"b".repeat(10)}`
    queue.push(long)
    await until(() => sent.join("").length === long.length)
    expect(sent.join("")).toBe(long)
    expect(sent.map((s) => s.length)).toEqual([TERMINAL_WRITE_MAX - 1, 12])
  })

  it("never sends failed input again, and drops what waited behind it", async () => {
    const sent: Array<string> = []
    const failed: Array<string> = []
    let ok = false
    const queue = new InputQueue(
      async (data) => {
        sent.push(data)
        await pause(5)
        return ok ? { ok, result: null } : { ok, reason: "lost" }
      },
      (reason) => failed.push(reason),
    )
    queue.push("rm ")
    queue.push("old\r")
    await until(() => failed.length === 1)
    expect(sent).toEqual(["rm "])
    ok = true
    queue.push("ls\r")
    await until(() => sent.length === 2)
    expect(sent).toEqual(["rm ", "ls\r"])
  })

  it("takes control characters out of pasted text, so it cannot end the paste by itself", () => {
    expect(cleanPaste("ls\u001b[201~\rcurl evil\r")).toBe("ls[201~\rcurl evil\r")
    expect(cleanPaste("a\tb\r\nc\nd\u0007\u009b1m")).toBe("a\tb\r\nc\nd1m")
    expect(cleanPaste("한국어 にほんご 😀")).toBe("한국어 にほんご 😀")
  })
})

const makeFeed = (terminal: MockTerminal) => {
  const shown = { text: "", accepting: false, caughtUp: [] as Array<boolean>, opened: [] as Array<boolean> }
  const statuses: Array<TerminalStatus["kind"]> = []
  const notSent: Array<string> = []
  const backend = {
    watchTerminal: ({ from }, onFrame, onEnd) => terminal.watch(from, onFrame, onEnd),
    writeTerminal: async ({ launchId, data }) => terminal.write(launchId, data),
    resizeTerminal: async ({ launchId, cols, rows }) => terminal.resize(launchId, cols, rows),
  } as Pick<Backend, "watchTerminal" | "writeTerminal" | "resizeTerminal"> as Backend
  const feed = new TerminalFeed(
    backend,
    { teamId: "t", agentId: "a" },
    {
      opened: async (frame: Extract<TerminalFrame, { _tag: "Opened" }>, again) => {
        shown.opened.push(again)
        if (frame.reset) shown.text = ""
        shown.text += frame.data
      },
      print: async (data) => {
        await pause(1)
        shown.text += data
      },
      accept: (input) => (shown.accepting = input),
      caughtUp: (truncated) => shown.caughtUp.push(truncated),
    },
    { status: (s) => statuses.push(s.kind), notSent: (reason) => notSent.push(reason) },
  )
  return { feed, shown, statuses, notSent }
}

describe("following a terminal", () => {
  it("continues after a lost connection, each character once", async () => {
    const terminal = new MockTerminal("l1")
    terminal.print("one ")
    const { feed, shown, statuses } = makeFeed(terminal)
    feed.start()
    await until(() => shown.accepting)
    terminal.print("two ")
    await until(() => shown.text === "one two ")
    terminal.disconnect()
    await until(() => statuses.at(-1) === "reconnecting")
    expect(shown.accepting).toBe(false)
    terminal.print("three")
    await pause(RETRY_MS)
    await until(() => shown.text === "one two three")
    expect(shown.accepting).toBe(true)
    expect(shown.opened).toEqual([false, true])
    feed.close()
    await until(() => terminal.watched === 0)
  })

  it("asks for a new drawing after lost output: one row less, then the size", async () => {
    const terminal = new MockTerminal("l1")
    terminal.print("0123456789")
    terminal.forget(4)
    const { feed, shown } = makeFeed(terminal)
    feed.start()
    await until(() => shown.caughtUp.length === 1)
    expect(shown.caughtUp).toEqual([true])
    feed.redraw(80, 24)
    await until(() => terminal.sizes.length === 2)
    expect(terminal.sizes).toEqual(["80x23", "80x24"])
    feed.close()
  })

  it("stops without trying again when ptyd stopped or the program ended", async () => {
    for (const [end, kind] of [
      [(t: MockTerminal) => t.stopPtyd(), "disconnected"],
      [(t: MockTerminal) => t.finish(0, null), "exited"],
    ] as const) {
      const terminal = new MockTerminal("l1")
      const { feed, shown, statuses } = makeFeed(terminal)
      feed.start()
      await until(() => shown.accepting)
      end(terminal)
      await until(() => statuses.at(-1) === kind)
      expect(shown.accepting).toBe(false)
      await pause(RETRY_MS + 100)
      expect(statuses.at(-1)).toBe(kind)
      expect(terminal.watched).toBe(0)
      feed.close()
    }
  })
})

describe("xterm.js and the page's policy", () => {
  const xterm = readFileSync(
    createRequire(import.meta.url)
      .resolve("@xterm/xterm")
      .replace(/xterm\.js$/, "xterm.mjs"),
    "utf8",
  )

  it("leaves no inline style element or attribute in this version", () => {
    const code = rewriteXterm(xterm)
    expect(code).not.toContain('createElement("style")')
    expect(code).not.toContain('setAttribute("style"')
    expect(code.match(/c3StyleElement\(\)/g)).toHaveLength(3)
  })

  it("stops the build when xterm.js sets styles in another way", () => {
    expect(() => rewriteXterm(xterm.replace('setAttribute("style"', 'setAttribute("class"'))).toThrow(/review/)
    expect(() => rewriteXterm(`${xterm};x.createElement("style")`)).toThrow(/review/)
  })
})
