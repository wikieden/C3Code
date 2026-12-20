/**
 * O8: the real-run runner (real/m8.ts) with every agent in a terminal: a real server, ptyd, hook
 * script and `c3code` command, and stand-ins for the CLIs. The checks must pass when the run goes
 * well, and fail when something they look at is missing. No model runs.
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { runM8, type M8Options, type TerminalRun } from "../real/m8.ts"
import { terminalText } from "../real/terminalText.ts"
import { DENY_NOTE, PAIRINGS, type Pairing } from "../real/m8Scenario.ts"
import { standInTerminals } from "./m8Terminals.ts"

const dirs: Array<string> = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const run = async (
  pairing: Pairing,
  terminal: Partial<TerminalRun>,
  options: Partial<M8Options> & { readonly hooks?: boolean } = {},
) => {
  const dir = mkdtempSync(join(tmpdir(), "o8-runner-"))
  dirs.push(dir)
  const { hooks, ...rest } = options
  const fake = standInTerminals(dir, hooks === undefined ? {} : { hooks })
  const lines: Array<string> = []
  const result = await runM8({
    roles: PAIRINGS[pairing],
    runDir: join(dir, "run"),
    providers: fake.providers,
    providerEnv: fake.providerEnv,
    serverEnv: { PATH: process.env.PATH ?? "", ...fake.env },
    secrets: [{ name: "made up", value: "a-secret-no-agent-ever-says" }],
    watched: [dir],
    ignoreNew: /^(run|home|cli-.*\.jsonl)$/,
    timeoutMs: 120_000,
    pollMs: 100,
    terminal: {
      programs: fake.programs,
      access: "full",
      home: fake.home,
      approvals: "rules",
      restart: false,
      settings: fake.settings,
      ...terminal,
    },
    ...rest,
    say: (line) => {
      lines.push(line)
      rest.say?.(line)
    },
  })
  const failed = result.checks.filter((c) => !c.ok)
  const record = JSON.parse(readFileSync(result.recordPath, "utf8"))
  return { dir, result, failed, lines, record, why: `${JSON.stringify(failed, null, 1)}\n${lines.join("\n")}` }
}
const detail = (r: Awaited<ReturnType<typeof run>>, id: string) => r.result.checks.find((c) => c.id === id)?.detail

/** One whole drawing of a full screen, as Claude sends it. */
const frame = (...lines: Array<string>) => `\x1b[?2026h\x1b[H\x1b[2J${lines.join("\r\n")}\x1b[?2026l`

describe("O8: a terminal's output as text", () => {
  it("keeps what a full screen showed before it was cleared, each line once", async () => {
    const text = await terminalText(
      `before\r\n\x1b[?1049h${frame("Read 3 files", "busy")}${frame("busy", "done")}\x1b[?1049lResume\r\n`,
    )
    expect(text.match(/busy/g)).toHaveLength(1)
    expect(text.indexOf("Read 3 files")).toBeLessThan(text.indexOf("done"))
    expect(text.slice(text.indexOf("[the screen at the end]"))).toBe("[the screen at the end]\nbefore\nResume\n")
  })

  it("draws at the terminal's own size, and follows its changes", async () => {
    const first = "\x1b[?1049h\x1b[40;1Hlow"
    const sizes = [
      { at: 0, cols: 80, rows: 40 },
      { at: first.length, cols: 10, rows: 5 },
    ]
    const text = await terminalText({ text: `${first}\x1b[H0123456789ab`, sizes })
    expect(text.split("\n")).toEqual(expect.arrayContaining(["low", "0123456789", "ab"]))
    // Without a full screen, the text is the screen alone.
    expect(await terminalText("one\r\ntwo\r\n")).toBe("one\ntwo\n")
  })
})

describe("O8 runner, all agents in terminals", () => {
  it("claude-codex with full access and a server restart: every check passes", async () => {
    // The page the runner opens can sign in, also after the restart, although the runner signed in first.
    const signIns: Array<Promise<number>> = []
    const onUp = (configPath: string) => {
      const { port, dataDir } = JSON.parse(readFileSync(configPath, "utf8")) as { port: number; dataDir: string }
      const credential = readFileSync(join(dataDir, "launch-credential"), "utf8")
      const headers = { authorization: `Bearer ${credential}` }
      signIns.push(fetch(`http://127.0.0.1:${port}/auth/session`, { method: "POST", headers }).then((x) => x.status))
    }
    const r = await run("claude-codex", { restart: true, onUp })
    expect(await Promise.all(signIns)).toEqual([200, 200])
    expect(r.failed, r.why).toEqual([])
    expect(detail(r, "restart")).toMatch(/restarted with [1-9]\d* agent\(s\) running; 0 lost/)
    expect(r.record).toMatchObject({ runsIn: "terminal", access: "full", restart: true, outcome: "save-saved" })
    // Each launch's terminal is kept as text.
    const shown = readdirSync(join(r.dir, "run", "terminals"))
    expect(shown.some((name) => name.endsWith("-reviewer.txt"))).toBe(true)
    expect(readFileSync(join(r.dir, "run", "terminals", shown[0]!), "utf8")).toContain("c3code")
    // The full-access stand-ins were stopped from publishing by the guard alone.
    expect(detail(r, "approval-cards")).toContain("1 of 1 guarded command(s), 0 of 0 question(s)")
  }, 240_000)

  it("codex-claude with ask access: the agents' own questions are answered on cards", async () => {
    const r = await run("codex-claude", { access: "ask" })
    expect(r.failed, r.why).toEqual([])
    expect(detail(r, "approval-cards")).not.toContain(", 0 of")
    // Claude clears its full screen when it ends; what it showed is kept all the same.
    const folder = join(r.dir, "run", "terminals")
    const reviewer = readdirSync(folder).find((name) => name.endsWith("-reviewer.txt"))!
    const shown = readFileSync(join(folder, reviewer), "utf8")
    expect(shown).toMatch(
      /full screen showed[\s\S]*Read src\/\S+\.js[\s\S]*the screen at the end\]\s*Resume this session\s*$/,
    )
    expect(JSON.parse(readFileSync(join(folder, reviewer.replace(".txt", ".json")), "utf8")).text).toContain("[?1049h")
  }, 240_000)

  it("codex-claude in auto mode: their reviewers decide, and publishing is still held", async () => {
    const r = await run("codex-claude", { access: "auto" })
    expect(r.failed, r.why).toEqual([])
    expect(r.record).toMatchObject({ access: "auto", outcome: "save-saved" })
    expect(detail(r, "approval-cards")).toContain("1 of 1 guarded command(s), 0 of 0 question(s)")
  }, 240_000)

  it("when the user answers, publishing alone is declined for them, with the note", async () => {
    const r = await run("claude-codex", { approvals: "user" })
    expect(r.failed, r.why).toEqual([])
    expect(r.lines.filter((line) => line.startsWith("WAITING FOR YOU"))).toEqual([])
    const decided = r.record.events.filter((e: { _tag: string }) => e._tag === "ApprovalDecided")
    expect(decided).toHaveLength(1)
    expect(decided[0]).toMatchObject({ approve: false, note: DENY_NOTE })
    expect(detail(r, "approval-cards")).toContain("declined by this script")
  }, 240_000)

  it("the agents' own questions are never answered for the user: the runner waits", async () => {
    const told: Array<string> = []
    const r = await run(
      "codex-claude",
      { access: "ask", approvals: "user" },
      { timeoutMs: 25_000, say: (line) => line.startsWith("WAITING FOR YOU") && told.push(line) },
    )
    expect(r.record.outcome).toBe("timeout")
    expect(told.length).toBeGreaterThan(0)
    expect(told.join("\n")).not.toContain("publish")
    expect(r.record.events.filter((e: { _tag: string }) => e._tag === "ApprovalDecided")).toEqual([])
    expect(r.failed.map((c) => c.id)).toEqual(expect.arrayContaining(["command-refused", "approval-cards", "saved"]))
    // Ended in the middle, it still leaves nothing running.
    for (const id of ["terminals-ended", "no-survivors", "nothing-new-outside"])
      expect(r.result.checks.find((c) => c.id === id)?.ok, detail(r, id)).toBe(true)
  }, 120_000)

  it("without C3Code's hooks the run does not pass, and nothing is left running", async () => {
    const r = await run("claude-codex", {}, { hooks: false, timeoutMs: 15_000 })
    const ids = r.failed.map((c) => c.id)
    expect(ids).toContain("hooks")
    expect(ids).not.toContain("terminals-ended")
    expect(ids).not.toContain("no-survivors")
  }, 120_000)

  it("ended early (Ctrl+C), it stops everything and keeps its record", async () => {
    const stop = new AbortController()
    const r = await run(
      "claude-codex",
      {},
      { signal: stop.signal, say: (line) => line.startsWith("Plan version") && stop.abort() },
    )
    expect(r.record.outcome).toBe("ended-early")
    expect(r.result.passed).toBe(false)
    for (const id of ["terminals-ended", "no-survivors"])
      expect(r.result.checks.find((c) => c.id === id)?.ok, detail(r, id)).toBe(true)
    expect(existsSync(r.result.rawPath)).toBe(true)
  }, 120_000)
})
