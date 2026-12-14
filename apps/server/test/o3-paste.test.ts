/**
 * O3: handing a running CLI its next message by bracketed paste (runtime/terminal/paste.ts),
 * on a real ptyd with the fake CLI, which records every byte typed into it.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { ensurePtyd, type PtydClient } from "@c3code/ptyd/client"
import { CLAUDE_TERMINAL } from "../src/runtime/providers/claude.ts"
import { CODEX_TERMINAL } from "../src/runtime/providers/codex.ts"
import { PASTE_END, PASTE_START, pasteReady, pasteSafe, typePaste } from "../src/runtime/terminal/paste.ts"

vi.setConfig({ testTimeout: 30_000 })

const FAKE = join(import.meta.dirname, "fixtures", "fake-terminal-cli.mjs")
let dir = ""
let client: PtydClient | null = null
afterEach(async () => {
  await client?.shutdown(false).catch(() => {})
  client = null
  rmSync(dir, { recursive: true, force: true })
})

const start = async (terminalId: string) => {
  dir = mkdtempSync(join(tmpdir(), "o3p-"))
  client = (await ensurePtyd({ socket: join(dir, "p.sock") })).client
  const log = join(dir, "cli.jsonl")
  await client.open({
    terminalId,
    file: process.execPath,
    args: [FAKE],
    cwd: dir,
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", TERM: "xterm-256color", FAKE_CLI_LOG: log },
    cols: 80,
    rows: 24,
  })
  const inputs = () =>
    existsSync(log)
      ? readFileSync(log, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l) as { event: string; data?: string; at?: number })
          .filter((e) => e.event === "input")
      : []
  return { to: client, inputs }
}

const until = async (check: () => boolean, what: string) => {
  const deadline = Date.now() + 10_000
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise((done) => setTimeout(done, 25))
  }
}

describe("O3: pasting a message into a running CLI", () => {
  it("keeps it one paste: no control character can end the paste or act as a key", () => {
    expect(pasteSafe(`a\u001b[201~b\r\nc\nd\te\u0003\u0007\u009b`)).toBe("a[201~b\rc\rd\te")
  })

  it("waits for bracketed paste, then types Claude's lead line, the paste, and Enter", async () => {
    const { to, inputs } = await start("c1")
    expect(await pasteReady(to, "c1", 10_000)).toBe(true)
    expect(await typePaste(to, "c1", CLAUDE_TERMINAL, "do this\u001b[201~ and this\nnext")).toBe(true)
    const expected = `${CLAUDE_TERMINAL.typedLead}${PASTE_START}do this[201~ and this\rnext${PASTE_END}\r`
    await until(
      () =>
        inputs()
          .map((e) => e.data)
          .join("") === expected,
      "the paste",
    )
  })

  it("presses Enter once more for Codex, a while later", async () => {
    const { to, inputs } = await start("x1")
    expect(await pasteReady(to, "x1", 10_000)).toBe(true)
    expect(await typePaste(to, "x1", CODEX_TERMINAL, "go")).toBe(true)
    await until(
      () =>
        inputs()
          .map((e) => e.data)
          .join("") === `${PASTE_START}go${PASTE_END}\r\r`,
      "both Enters",
    )
    const enters = inputs().filter((e) => e.data!.endsWith("\r"))
    expect(enters.at(-1)!.at! - enters.at(-2)!.at!).toBeGreaterThanOrEqual(1000)
  })

  it("does not paste into a program that has exited or never turned bracketed paste on", async () => {
    const { to, inputs } = await start("c2")
    // A program that never turns bracketed paste on.
    await to.open({
      terminalId: "cat",
      file: "/bin/cat",
      args: [],
      cwd: dir,
      env: { PATH: "/usr/bin:/bin" },
      cols: 80,
      rows: 24,
    })
    expect(await pasteReady(to, "cat", 500)).toBe(false)
    await to.write("c2", "EXIT")
    await until(() => inputs().length > 0, "the exit")
    await new Promise((done) => setTimeout(done, 300))
    expect(await pasteReady(to, "c2", 500)).toBe(false)
    expect(await pasteReady(to, "nowhere", 500)).toBe(false)
    expect(await typePaste(to, "c2", CLAUDE_TERMINAL, "late")).toBe(false)
  })
})
