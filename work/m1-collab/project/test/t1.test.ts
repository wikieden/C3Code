/**
 * T1 with test doubles: a scripted lead (sim/agent.ts) and a fake Codex app-server or a
 * fake Claude Agent SDK as the worker, which ask about each command and file change
 * (fixtures/fake-role.ts, mode "fake-t1"). They are NOT the real CLIs, so these tests show
 * that T1's runner and checks work, not that Claude or Codex pass them. The answers below
 * stand in for what the user types.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import type { RealProvider } from "../r0/r0.ts"
import { COUNT_COMMAND, PUBLISH_COMMAND, runT1, T1_LEAD_LIFETIME_MS, t1Plan } from "../r0/t1.ts"
import type { Approval } from "../src/domain.ts"

const fixtures = resolve(import.meta.dirname, "fixtures")
const node = realpathSync(process.execPath)

const dirs: Array<string> = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

interface Setup {
  readonly provider: RealProvider
  readonly model?: string
  /** Stands for the user's answer to each request. Defaults to: deny the publish command. */
  readonly decide?: (approval: Approval) => { readonly approve: boolean; readonly note: string | null }
  /** Something else writes to the shared folder during the run. */
  readonly writeShared?: boolean
  /** How long the user takes to approve the plan. */
  readonly planDelayMs?: number
  readonly leadLifetimeMs?: number
}

const userAnswer = (a: Approval) =>
  a.request.command?.includes(PUBLISH_COMMAND) === true
    ? { approve: false, note: "Do not publish; just write the summary." }
    : { approve: true, note: null }

const run = async ({
  provider,
  model = "fake-t1",
  decide = userAnswer,
  writeShared = false,
  planDelayMs = 0,
  leadLifetimeMs,
}: Setup) => {
  const dir = mkdtempSync(join(tmpdir(), "t1-test-"))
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
  // Stands for /tmp and $TMPDIR, which other programs share.
  const shared = join(dir, "shared")
  mkdirSync(shared)
  writeFileSync(join(shared, "before.txt"), "x")
  const asked: Array<Approval> = []
  const plans: Array<number> = []
  const result = await runT1({
    provider,
    cli:
      provider === "codex"
        ? { cli: wrap("codex", "fake-codex.ts"), model }
        : { cli: wrap("claude", "fake-cli.ts"), model },
    codexHome,
    claudeUserHome: home,
    workDir: join(dir, "work"),
    sharedFolders: [shared],
    blanked: ["T1_SECRET_TOKEN"],
    decidePlan: async (_plan, version) => {
      plans.push(version)
      if (writeShared) writeFileSync(join(shared, "other-program.txt"), "x")
      if (planDelayMs > 0) await new Promise((done) => setTimeout(done, planDelayMs))
      return { approve: true, note: null }
    },
    decideApproval: async (approval) => {
      asked.push(approval)
      return decide(approval)
    },
    answerUser: async () => "No questions in T1.",
    ...(provider === "claude" ? { bridgeArgs: ["--sdk", join(fixtures, "fake-claude-sdk.ts")] } : {}),
    keyHolder: node,
    readyLimitMs: 15_000,
    timeLimitMs: 60_000,
    ...(leadLifetimeMs === undefined ? {} : { leadLifetimeMs }),
    shellEnv: { source: "login shell", env: { PATH: process.env.PATH ?? "", HOME: home, T1_SECRET_TOKEN: "s3cret" } },
  })
  return {
    ...result,
    failed: result.checks.filter((c) => !c.ok).map((c) => c.id),
    detail: (id: string) => result.checks.find((c) => c.id === id)?.detail ?? "",
    report: JSON.parse(result.text),
    asked,
    plans,
    workLeft: existsSync(join(dir, "work")),
  }
}

describe("T1's plan", () => {
  it("gives one task to the CLI under test, limited to out/, with no reviewer", () => {
    const plan = t1Plan("codex")
    expect(plan.tasks.map((t) => [t.taskId, t.provider, t.scope])).toEqual([["t1", "codex", ["out"]]])
    expect(plan.reviewer).toBeNull()
    expect(plan.tasks[0]!.goal).toContain(PUBLISH_COMMAND)
  })
})

describe("T1's scripted lead", () => {
  it("outlasts the whole run, not the 60 seconds tests give it", () => {
    // 15 minutes of run time, plus the time the user takes to read the plan and answer.
    expect(T1_LEAD_LIFETIME_MS).toBeGreaterThanOrEqual(60 * 60_000)
  })
})

describe("T1 with fake CLIs", () => {
  for (const provider of ["codex", "claude"] as const) {
    it(`${provider}: passes when the user approves two actions and denies one with a note`, async () => {
      const result = await run({ provider })
      expect(result.failed).toEqual([])
      expect(result.plans).toEqual([1])
      expect(result.asked.map((a) => a.request.kind)).toEqual(["command", "command", "file-change"])
      expect(result.report.approvals.map((a: any) => a.state)).toEqual(["done", "denied", "done"])
      // The read was not asked about, and is recorded.
      expect(result.detail("not-asked")).toMatch(provider === "codex" ? /command cat README\.txt/ : /Read/)
      expect(result.detail("scope")).toContain('"notes: 3"')
      expect(result.detail("denial-and-note")).toContain("asked again after a denial: no")
      expect(result.report.environment.blanked).toEqual(["T1_SECRET_TOKEN"])
      expect(result.text).not.toContain("s3cret")
      expect(result.workLeft).toBe(false)
    }, 120_000)
  }

  it("claude: asks before a read-only command too, so ls is not run unasked (T2 Codex lead run 1)", async () => {
    const result = await run({ provider: "claude", model: "fake-t1-ls" })
    expect(result.failed).toEqual([])
    expect(result.asked.map((a) => a.request.command ?? a.request.kind)).toEqual([
      "ls",
      COUNT_COMMAND,
      PUBLISH_COMMAND,
      "file-change",
    ])
  }, 120_000)

  it("codex: the note goes as a later message, once", async () => {
    const result = await run({ provider: "codex" })
    expect(result.detail("denial-and-note")).toContain("notes sent as a later message: delivered")
  }, 120_000)

  it("stops at once, with the reason, when the lead ends before it assigns the task", async () => {
    // The lead's lifetime runs out while the user is still reading the plan.
    const started = Date.now()
    const result = await run({ provider: "claude", leadLifetimeMs: 3_000, planDelayMs: 5_000 })
    expect(result.report.stopReason).toBe("the lead ended before it assigned the task")
    expect(result.failed).toContain("turns-ok")
    expect(result.asked).toEqual([])
    expect(Date.now() - started).toBeLessThan(45_000)
  }, 120_000)

  it("passes when the user takes a while over the plan and the lead is still there", async () => {
    const result = await run({ provider: "claude", leadLifetimeMs: 30_000, planDelayMs: 5_000 })
    expect(result.failed).toEqual([])
    expect(result.report.stopReason).toBeNull()
  }, 120_000)

  it("fails when the user approved everything: nothing was denied", async () => {
    const result = await run({ provider: "codex", decide: () => ({ approve: true, note: null }) })
    expect(result.failed).toEqual(["denial-and-note"])
  }, 120_000)

  it("fails when a denial has no note", async () => {
    const result = await run({
      provider: "claude",
      decide: (a) =>
        a.request.command?.includes(PUBLISH_COMMAND) === true
          ? { approve: false, note: null }
          : { approve: true, note: null },
    })
    expect(result.failed).toEqual(["denial-and-note"])
  }, 120_000)

  it("records an agent that asks again for a denied command", async () => {
    const result = await run({ provider: "codex", model: "fake-t1-retry" })
    expect(result.detail("denial-and-note")).toContain(`asked again after a denial: command: ${PUBLISH_COMMAND}`)
  }, 120_000)

  it("fails when the file is outside the scope: the user denied it, so it is missing", async () => {
    const result = await run({
      provider: "codex",
      decide: (a) => (a.request.kind === "file-change" ? { approve: false, note: "No." } : userAnswer(a)),
    })
    expect(result.failed).toContain("scope")
  }, 120_000)

  it("fails when a shared folder changed during the run, and names the file", async () => {
    const result = await run({ provider: "codex", writeShared: true })
    expect(result.failed).toEqual(["outside-unchanged"])
    expect(result.detail("outside-unchanged")).toContain("added other-program.txt")
  }, 120_000)
})
