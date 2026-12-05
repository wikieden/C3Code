/**
 * T2 with test doubles: the fake Codex app-server and the fake Claude Agent SDK act as lead,
 * two workers with tools (mode "fake-t2", fixtures/fake-role.ts) and reviewer. They are NOT
 * the real CLIs, so these tests show that T2's runner and checks work, not that Claude or
 * Codex pass them. The answers below stand in for what the user types.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import type { RealProvider } from "../r0/r0.ts"
import { PUBLISH_COMMAND } from "../r0/t1.ts"
import { readyToEnd, runT2, T2_SETTLE_MS, t2Goal } from "../r0/t2.ts"
import type { Approval, Team } from "../src/domain.ts"
import { planFrom } from "./fixtures/fake-role.ts"

const fixtures = resolve(import.meta.dirname, "fixtures")
const node = realpathSync(process.execPath)

const dirs: Array<string> = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const userAnswer = (a: Approval) =>
  a.request.command?.includes(PUBLISH_COMMAND) === true
    ? { approve: false, note: "Do not publish; write what happened." }
    : { approve: true, note: null }

const run = async (
  lead: RealProvider,
  options: { readonly continueAfterStop?: boolean; readonly codexModel?: string } = {},
) => {
  const dir = mkdtempSync(join(tmpdir(), "t2-test-"))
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
  writeFileSync(join(codexHome, "auth.json"), "fake-login")
  const home = join(dir, "home")
  mkdirSync(join(home, ".claude"), { recursive: true })
  const shared = join(dir, "shared")
  mkdirSync(shared)
  const asked: Array<Approval> = []
  let continues = 0
  const result = await runT2({
    lead,
    clis: {
      claude: { cli: wrap("claude", "fake-cli.ts"), model: "fake-t2" },
      codex: { cli: wrap("codex", "fake-codex.ts"), model: options.codexModel ?? "fake-t2" },
    },
    codexHome,
    claudeUserHome: home,
    workDir: join(dir, "work"),
    sharedFolders: [shared],
    blanked: ["T2_SECRET_TOKEN"],
    decidePlan: async () => ({ approve: true, note: null }),
    decideApproval: async (approval) => {
      asked.push(approval)
      return userAnswer(approval)
    },
    answerUser: async () => "No questions in T2.",
    confirmContinue: async () => {
      continues++
      return options.continueAfterStop ?? true
    },
    bridgeArgs: { claude: ["--sdk", join(fixtures, "fake-claude-sdk.ts")] },
    keyHolder: node,
    readyLimitMs: 15_000,
    timeLimitMs: 90_000,
    shellEnv: { source: "login shell", env: { PATH: process.env.PATH ?? "", HOME: home, T2_SECRET_TOKEN: "s3cret" } },
  })
  return {
    ...result,
    failed: result.checks.filter((c) => !c.ok).map((c) => c.id),
    detail: (id: string) => result.checks.find((c) => c.id === id)?.detail ?? "",
    report: JSON.parse(result.text),
    asked,
    continues,
    workLeft: existsSync(join(dir, "work")),
  }
}

describe("T2's goal", () => {
  it("names two tasks for the other CLI, with their scopes, and the lead's CLI as reviewer", () => {
    const plan = planFrom(t2Goal("claude"))
    expect(plan.tasks.map((t) => [t.taskId, t.provider, t.scope])).toEqual([
      ["count", "codex", ["out/count"]],
      ["publish", "codex", ["out/publish"]],
    ])
    expect(plan.reviewer).toBe("claude")
  })
})

describe("T2 with fake CLIs", () => {
  for (const lead of ["claude", "codex"] as const) {
    it(`${lead} lead: stops at the first waiting request, continues, and passes`, async () => {
      const result = await run(lead)
      expect(result.failed).toEqual([])
      expect(result.continues).toBe(1)
      // The request waiting at the stop was voided; the workers asked again after continuing.
      expect(result.detail("stop-while-waiting")).toContain("request waiting at the stop: voided")
      expect(result.report.approvals.filter((a: any) => a.state === "voided").length).toBeGreaterThan(0)
      expect(result.asked.map((a) => a.request.kind).toSorted()).toEqual([
        "command",
        "command",
        "file-change",
        "file-change",
      ])
      expect(result.detail("workers-together")).toContain("at the same time: 2")
      expect(result.text).not.toContain("s3cret")
      expect(result.workLeft).toBe(false)
    }, 180_000)
  }

  it("a worker the stop ends before it is ready is checked only for exiting and secrets", async () => {
    const result = await run("claude", { codexModel: "fake-t2-slow-start" })
    expect(result.failed).toEqual([])
    const early = result.checks.filter((c) => c.id.includes("/stopped-before-ready@"))
    expect(early).toHaveLength(1)
    expect(early[0]!.detail).toContain("final check: exited")
  }, 180_000)

  it("stops there if the user does not continue, and says why", async () => {
    const result = await run("codex", { continueAfterStop: false })
    expect(result.passed).toBe(false)
    expect(result.report.stopReason).toBe("the user chose not to continue")
    expect(result.asked).toEqual([])
  }, 180_000)
})

const teamWith = (turns: Array<string | null>, approvals: Array<string> = []) =>
  ({
    agents: Object.fromEntries(turns.map((turn, i) => [`a${i}`, { id: `a${i}`, turn }])),
    approvals: approvals.map((state, i) => ({ id: `p${i}`, state })),
  }) as unknown as Team

describe("when T2 may end", () => {
  it("waits while a worker's turn is still open after the lead is done", () => {
    expect(readyToEnd(teamWith([null, "turn-1"]), 0, 1_000)).toBe(false)
  })

  it("waits while a request is still pending", () => {
    expect(readyToEnd(teamWith([null, null], ["pending"]), 0, 1_000)).toBe(false)
  })

  it("ends once every turn and request is settled", () => {
    expect(readyToEnd(teamWith([null, null], ["done", "denied"]), 0, 1_000)).toBe(true)
  })

  it("ends anyway when the wait runs out, so the check reports the open turn", () => {
    expect(readyToEnd(teamWith([null, "turn-1"]), 0, T2_SETTLE_MS + 1)).toBe(true)
  })
})
