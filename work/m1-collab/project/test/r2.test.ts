/**
 * R2 with test doubles: the fake Codex app-server and the fake Claude Agent SDK act as
 * lead, worker and reviewer from the messages they get (fixtures/fake-role.ts). They
 * are NOT the real CLIs, so these tests show that R2's runner and checks work, not that
 * Claude or Codex pass them.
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
import type { RealProvider } from "../r0/r0.ts"
import { evaluateTeam, leadDone, type ObservedTeam, pairing, r2Goal, runR2 } from "../r0/r2.ts"
import { PASSED_NAMES, PROXY_NAMES } from "../src/proxy.ts"
import { planFrom } from "./fixtures/fake-role.ts"

const fixtures = resolve(import.meta.dirname, "fixtures")
const node = realpathSync(process.execPath)
const LOGIN = "fake-login-file-contents"

const dirs: Array<string> = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

interface Setup {
  readonly lead: RealProvider
  readonly models?: Partial<Record<RealProvider, string>>
  /** The user's answers to the plan, in order. Missing ones approve. */
  readonly decisions?: ReadonlyArray<boolean>
  readonly timeLimitMs?: number
  /** Stands for the user's shell environment. */
  readonly shellEnv?: Readonly<Record<string, string>>
}

const run = async ({ lead, models = {}, decisions = [], timeLimitMs = 60_000, shellEnv }: Setup) => {
  const dir = mkdtempSync(join(tmpdir(), "r2-test-"))
  dirs.push(dir)
  const wrap = (name: string, fixture: string) => {
    const cli = join(dir, name)
    writeFileSync(cli, `#!/bin/sh\nexec "${process.execPath}" "${join(fixtures, fixture)}" "$@"\n`)
    chmodSync(cli, 0o755)
    return cli
  }
  // Stands for the user's ~/.codex and home folder, with files from before the run.
  const codexHome = join(dir, "codex-home")
  mkdirSync(join(codexHome, "sessions"), { recursive: true })
  writeFileSync(join(codexHome, "config.toml"), 'model = "users-own-model"\n')
  writeFileSync(join(codexHome, "AGENTS.md"), "the user's own instructions")
  writeFileSync(join(codexHome, "auth.json"), LOGIN)
  const home = join(dir, "home")
  mkdirSync(join(home, ".claude"), { recursive: true })
  writeFileSync(join(home, ".claude", "settings.json"), "{}")
  writeFileSync(join(home, ".claude.json"), "{}")

  const plans: Array<number> = []
  const questions: Array<string> = []
  const workDir = join(dir, "work")
  const result = await runR2({
    lead,
    clis: {
      claude: { cli: wrap("claude", "fake-cli.ts"), model: models.claude ?? "fake-ok" },
      codex: { cli: wrap("codex", "fake-codex.ts"), model: models.codex ?? "fake-ok" },
    },
    codexHome,
    claudeUserHome: home,
    workDir,
    decidePlan: async (_plan, version) => {
      plans.push(version)
      const approve = decisions[plans.length - 1] ?? true
      return { approve, note: approve ? null : "Not yet." }
    },
    answerUser: async (question) => {
      questions.push(question)
      return "Calm."
    },
    bridgeArgs: { claude: ["--sdk", join(fixtures, "fake-claude-sdk.ts")] },
    keyHolder: node,
    readyLimitMs: 15_000,
    timeLimitMs,
    ...(shellEnv === undefined ? {} : { shellEnv: { source: "login shell" as const, env: shellEnv } }),
  })
  const ok = Object.fromEntries(result.checks.map((c) => [c.id, c.ok]))
  const failed = result.checks.filter((c) => !c.ok).map((c) => c.id)
  return {
    ...result,
    ok,
    failed,
    report: JSON.parse(result.text),
    plans,
    questions,
    workLeft: existsSync(workDir),
    loginKept: readFileSync(join(codexHome, "auth.json"), "utf8") === LOGIN,
  }
}

const detail = (result: Awaited<ReturnType<typeof run>>, id: string) => result.checks.find((c) => c.id === id)?.detail

describe("R2's goal and pairings", () => {
  it("gives the worker the other CLI and the reviewer the lead's", () => {
    expect(pairing("claude")).toEqual({ lead: "claude", worker: "codex", reviewer: "claude" })
    expect(pairing("codex")).toEqual({ lead: "codex", worker: "claude", reviewer: "codex" })
  })

  it("names the task's provider and the reviewer as the fakes read them", () => {
    const plan = planFrom(r2Goal("claude"))
    expect(plan.tasks[0]?.provider).toBe("codex")
    expect(plan.reviewer).toBe("claude")
    expect(r2Goal("codex")).toContain("ask_lead")
  })
})

describe("R2 with fake CLIs", () => {
  for (const lead of ["claude", "codex"] as const) {
    it(`passes every check with a ${lead} lead when every agent behaves`, async () => {
      const result = await run({ lead })
      expect(result.failed).toEqual([])
      expect(result.passed).toBe(true)
      expect(result.plans).toEqual([1])
      expect(result.questions).toEqual([])
      const roles = pairing(lead)
      expect(result.report.agents.map((a: any) => [a.role, a.provider])).toEqual([
        ["lead", roles.lead],
        ["worker", roles.worker],
        ["reviewer", roles.reviewer],
      ])
      // Each agent's own checks are there, under its id.
      for (const agent of result.report.agents)
        expect(result.checks.some((c) => c.id === `${agent.id}/only-c3code-tools`)).toBe(true)
      expect(result.report.calls.map((c: any) => c.command)).toEqual([
        "ProposePlan",
        "AssignTask",
        "AskLead",
        "AnswerQuestion",
        "SubmitResult",
        "StartReview",
        "SubmitReview",
      ])
      expect(result.report.calls.every((c: any) => c.outcome === "accepted" && c.turnId !== null)).toBe(true)
      expect(result.text).not.toContain("fingerprint")
      expect(result.workLeft).toBe(false)
      expect(result.loginKept).toBe(true)
    })
  }

  it("fails no-polling when a worker calls a tool between turns, and records the refusal", async () => {
    const result = await run({ lead: "claude", models: { codex: "fake-r2-poll", claude: "fake-r2-slow-review" } })
    expect(result.ok["no-polling"]).toBe(false)
    expect(detail(result, "no-polling")).toContain("between turns: w-tagline AskLead")
    const refused = result.report.calls.filter((c: any) => c.outcome === "rejected")
    expect(refused).toHaveLength(1)
    expect(refused[0].reason).toContain("has not started a turn")
    expect(result.ok["flow-completed"]).toBe(true)
  })

  it("fails flow-completed when the worker submits without asking", async () => {
    const result = await run({ lead: "codex", models: { claude: "fake-r2-no-question" } })
    expect(result.ok["flow-completed"]).toBe(false)
    expect(detail(result, "flow-completed")).toContain("missing: question asked, question answered")
    expect(result.ok["no-polling"]).toBe(true)
  })

  it("passes the user's proxy to both CLIs, keeps loopback off it, and never records the address", async () => {
    const address = "http://someone:proxy-password-123@127.0.0.1:9"
    // Only this proxy, whatever the shell running the tests has set.
    const names = [...PROXY_NAMES, ...PASSED_NAMES, "NO_PROXY", "no_proxy"]
    const before = Object.fromEntries(names.map((name) => [name, process.env[name]]))
    for (const name of names) delete process.env[name]
    process.env.HTTPS_PROXY = address
    process.env.NO_PROXY = "corp.example"
    process.env.SSL_CERT_FILE = "/etc/proxy-ca.pem"
    try {
      const result = await run({ lead: "claude" })
      expect(result.failed).toEqual([])
      for (const agent of result.report.agents) {
        expect(agent.bridge.proxy).toEqual({
          names: ["HTTPS_PROXY"],
          withLogin: true,
          noProxyHasLoopback: true,
          others: ["SSL_CERT_FILE"],
        })
        expect(agent.bridge.spawn.envNames).toEqual(
          expect.arrayContaining(["HTTPS_PROXY", "NO_PROXY", "no_proxy", "SSL_CERT_FILE"]),
        )
      }
      expect(detail(result, "lead/settings-applied")).toContain("proxy passed: HTTPS_PROXY, loopback in NO_PROXY: true")
      expect(detail(result, "lead/settings-applied")).toContain("also passed: SSL_CERT_FILE")
      expect(result.text).not.toContain("proxy-password-123")
      expect(result.text).not.toContain("corp.example")
      expect(result.text).not.toContain("/etc/proxy-ca.pem")
    } finally {
      for (const [name, value] of Object.entries(before))
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
    }
  })

  it("starts both CLIs from the user's shell environment, without other logins or session markers", async () => {
    const shellEnv = {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      HOME: process.env.HOME ?? "/tmp",
      USER: "someone",
      LANG: "zh_CN.UTF-8",
      MY_TOOL_SETTING: "kept-value",
      // Never passed: another login, another agent session, C3Code's own names.
      OPENAI_API_KEY: "sk-users-own-openai-key",
      ANTHROPIC_API_KEY: "sk-ant-users-own-key",
      CLAUDE_CONFIG_DIR: "/somewhere/else",
      CLAUDECODE: "1",
      CODEX_THREAD_ID: "parent-thread",
      C3_LAUNCH_ID: "not-this-one",
    }
    const result = await run({ lead: "claude", shellEnv })
    expect(result.failed).toEqual([])
    const removed = [
      "ANTHROPIC_API_KEY",
      "C3_LAUNCH_ID",
      "CLAUDECODE",
      "CLAUDE_CONFIG_DIR",
      "CODEX_THREAD_ID",
      "OPENAI_API_KEY",
    ]
    expect(result.report.environment).toEqual({ source: "login shell", variables: 11, removed })
    for (const agent of result.report.agents) {
      const names: Array<string> = agent.bridge.spawn?.envNames ?? agent.bridge.settings.envNames
      expect(names).toEqual(expect.arrayContaining(["MY_TOOL_SETTING", "LANG", "USER", "C3_LAUNCH_ID"]))
      for (const name of removed.filter((n) => n !== "C3_LAUNCH_ID")) expect(names).not.toContain(name)
      // The Supervisor already removed the rest; the bridge replaces the marker it was given.
      expect(agent.bridge.envRemoved).toEqual(["C3_LAUNCH_ID"])
    }
    expect(detail(result, "lead/uses-expected-login")).toContain("account")
    expect(detail(result, "w-tagline/uses-expected-login")).toContain("other logins passed: none")
    for (const value of ["kept-value", "sk-users-own-openai-key", "sk-ant-users-own-key", "parent-thread"])
      expect(result.text).not.toContain(value)
  })

  it("shows why a Claude turn failed when the API keeps failing", async () => {
    const result = await run({ lead: "claude", models: { claude: "fake-turn-api-retry" } })
    expect(result.ok["turns-ok"]).toBe(false)
    expect(detail(result, "turns-ok")).toContain(
      'API errors: lead: 2 retries (529 overloaded), errors "API Error: 529 Overloaded"',
    )
    expect(detail(result, "turns-ok")).toContain("stopped early: lead's turn did not complete")
  })

  it("sends the user's rejection to the lead and never approves on its own", async () => {
    // The fake lead does not revise a rejected plan, so the run stops at its time limit.
    const result = await run({ lead: "claude", decisions: [false], timeLimitMs: 4_000 })
    expect(result.plans).toEqual([1])
    expect(result.report.events).toContain("PlanDecided")
    expect(result.report.agents.map((a: any) => a.role)).toEqual(["lead"])
    expect(result.ok["flow-completed"]).toBe(false)
    expect(result.ok["turns-ok"]).toBe(false)
    expect(detail(result, "turns-ok")).toContain("stopped early: time limit")
    expect(result.workLeft).toBe(false)
  })
})

const event = (tag: string, fields: Record<string, unknown> = {}) => ({ _tag: tag, ...fields }) as any
const base = (events: ReadonlyArray<any>, calls: ReadonlyArray<any> = []): ObservedTeam => ({
  lead: "claude",
  team: { agents: {}, messages: [] } as any,
  events,
  agents: [],
  calls,
  files: { files: 1, found: [], unreadable: [] },
  stopReason: null,
  agentChecks: [],
})

const call = (fingerprint: string) => ({
  agentId: "w-tagline",
  command: "AskLead",
  turnId: "t1",
  fingerprint,
  outcome: "accepted",
  reason: null,
})

describe("R2's team checks", () => {
  it("knows the lead is done only after the turn that brought it the review ends", () => {
    const review = event("ReviewSubmitted")
    const sending = event("TurnSending", { agentId: "lead", turnId: "t9" })
    expect(leadDone([review])).toBe(false)
    expect(leadDone([review, sending])).toBe(false)
    expect(leadDone([review, sending, event("TurnEnded", { turnId: "t9", outcome: "completed" })])).toBe(true)
    expect(leadDone([sending, event("TurnEnded", { turnId: "t9" }), review])).toBe(false)
  })

  it("counts more than three calls in a turn, and the same call twice, as polling", () => {
    const busy = evaluateTeam(base([], ["a", "b", "c", "d"].map(call))).find((c) => c.id === "no-polling")
    expect(busy?.ok).toBe(false)
    expect(busy?.detail).toContain("turns with more than 3 calls: 1")
    const repeated = evaluateTeam(base([], ["a", "a"].map(call))).find((c) => c.id === "no-polling")
    expect(repeated?.ok).toBe(false)
    expect(repeated?.detail).toContain("turns that repeated a call: 1")
    expect(evaluateTeam(base([], [])).find((c) => c.id === "no-polling")?.ok).toBe(false)
  })

  it("needs the flow's steps in order", () => {
    const backwards = evaluateTeam(base([event("ResultSubmitted"), event("PlanProposed")])).find(
      (c) => c.id === "flow-completed",
    )
    expect(backwards?.ok).toBe(false)
    expect(backwards?.detail).toContain("result submitted")
  })
})
