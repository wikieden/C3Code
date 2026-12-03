/**
 * R3 with test doubles (fixtures/fake-role.ts), for both pairings. Mode "fake-r3-slow"
 * makes the worker's turn with the answer and the reviewer's first turn take a few
 * seconds, so the stop and the server kill land inside them. These tests show that R3's
 * runner and checks work, not that Claude or Codex pass them.
 */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import type { Event } from "../src/contracts.ts"
import type { RealProvider } from "../r0/r0.ts"
import { openTurns, runR3 } from "../r0/r3.ts"

const fixtures = resolve(import.meta.dirname, "fixtures")
const node = realpathSync(process.execPath)
const LOGIN = "fake-login-file-contents"

const dirs: Array<string> = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const run = async (lead: RealProvider, options: { readonly continueAfter?: ReadonlyArray<boolean> } = {}) => {
  const dir = mkdtempSync(join(tmpdir(), "r3-test-"))
  dirs.push(dir)
  const wrap = (name: string, fixture: string) => {
    const cli = join(dir, name)
    writeFileSync(cli, `#!/bin/sh\nexec "${process.execPath}" "${join(fixtures, fixture)}" "$@"\n`)
    chmodSync(cli, 0o755)
    return cli
  }
  const codexHome = join(dir, "codex-home")
  mkdirSync(join(codexHome, "sessions"), { recursive: true })
  writeFileSync(join(codexHome, "config.toml"), 'model = "users-own-model"\n')
  writeFileSync(join(codexHome, "AGENTS.md"), "the user's own instructions")
  writeFileSync(join(codexHome, "auth.json"), LOGIN)
  const home = join(dir, "home")
  mkdirSync(join(home, ".claude"), { recursive: true })
  writeFileSync(join(home, ".claude.json"), "{}")

  const asked: Array<string> = []
  const workDir = join(dir, "work")
  const result = await runR3({
    lead,
    clis: {
      claude: { cli: wrap("claude", "fake-cli.ts"), model: "fake-r3-slow" },
      codex: { cli: wrap("codex", "fake-codex.ts"), model: "fake-r3-slow" },
    },
    codexHome,
    claudeUserHome: home,
    workDir,
    decidePlan: async () => ({ approve: true, note: null }),
    answerUser: async () => "Calm.",
    confirmContinue: async (after) => {
      asked.push(after)
      return options.continueAfter?.[asked.length - 1] ?? true
    },
    bridgeArgs: { claude: ["--sdk", join(fixtures, "fake-claude-sdk.ts")] },
    keyHolder: node,
    readyLimitMs: 15_000,
    timeLimitMs: 60_000,
  })
  const report = JSON.parse(result.text)
  return {
    ...result,
    report,
    asked,
    failed: result.checks.filter((c) => !c.ok).map((c) => `${c.id}: ${c.detail}`),
    detail: (id: string) => result.checks.find((c) => c.id === id)?.detail,
    workLeft: existsSync(workDir),
    loginKept: readFileSync(join(codexHome, "auth.json"), "utf8") === LOGIN,
  }
}

describe("R3 with test doubles", () => {
  for (const lead of ["claude", "codex"] as const) {
    it(`passes with lead ${lead}: duplicates, a stop, a restart and two continues`, async () => {
      const result = await run(lead)
      expect(result.failed).toEqual([])
      expect(result.asked).toEqual(["stop", "restart"])
      const launches = result.report.launches.map((l: { role: string; launch: number }) => `${l.role}#${l.launch}`)
      expect(launches.toSorted()).toEqual(
        ["lead#1", "lead#2", "lead#3", "worker#1", "worker#2", "reviewer#1", "reviewer#2"].toSorted(),
      )
      // The worker's question was sent twice more by R3, and neither counts as the agent's.
      expect(result.report.calls.filter((c: { sentAgainByR3: boolean }) => c.sentAgainByR3)).toHaveLength(2)
      expect(result.detail("stop-during-work")).toContain("stopped during: the worker's turn, after the answer: true")
      expect(result.detail("restart")).toContain("killed during: the reviewer's turn")
      expect(result.workLeft).toBe(false)
      expect(result.loginKept).toBe(true)
    }, 150_000)
  }

  it("ends the run when the user does not continue after the stop", async () => {
    const result = await run("codex", { continueAfter: [false] })
    expect(result.asked).toEqual(["stop"])
    expect(result.passed).toBe(false)
    expect(result.report.stopReason).toBe("you did not continue after the stop")
    // Nothing was started again, and nothing was left running.
    expect(result.checks.find((c) => c.id === "stop-during-work")?.ok).toBe(true)
    expect(result.checks.find((c) => c.id === "continued-after-confirm")?.ok).toBe(false)
    expect(result.report.launches).toHaveLength(2)
    expect(result.report.launches.every((l: { finalCheck: string }) => l.finalCheck === "exited")).toBe(true)
  }, 120_000)
})

describe("turns cut short", () => {
  it("are the turns sent and not ended before the break", () => {
    const launch = { agentId: "w", launchId: "l" }
    const events = [
      { _tag: "TurnSending", ...launch, turnId: "t1" },
      { _tag: "TurnEnded", ...launch, turnId: "t1", outcome: "completed" },
      { _tag: "TurnSending", ...launch, turnId: "t2" },
      { _tag: "TeamStatusChanged", status: "stopping" },
      { _tag: "TurnEnded", ...launch, turnId: "t2", outcome: "interrupted" },
    ] as unknown as ReadonlyArray<Event>
    expect(openTurns(events, 3)).toEqual(["t2"])
    expect(openTurns(events, 2)).toEqual([])
  })
})
