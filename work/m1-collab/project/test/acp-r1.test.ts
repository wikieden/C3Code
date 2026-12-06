/**
 * M4 R1 runner (r0/t1.ts with an ACP worker), with the fake ACP agent (fixtures/fake-acp.ts)
 * in place of dsh or Antigravity: the scripted lead, the real server, bridge, SDK, git
 * worktree, processes and file scans, answered by the test's automatic rules.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { decidePlan, decideRequest, workRootsOf } from "../r0/autoAnswers.ts"
import { acpCostUsd, COUNT_COMMAND, PUBLISH_COMMAND, runT1, SUMMARY_FILE } from "../r0/t1.ts"

const root = resolve(import.meta.dirname, "..")
const node = realpathSync(process.execPath)
const KEY = "fake-deepseek-key-0123456789"
const dirs: Array<string> = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const r1 = async (mode: string, extra: { stopAtFirstRequest?: boolean; touchUser?: boolean } = {}) => {
  const dir = mkdtempSync(join(tmpdir(), "acp-r1-"))
  dirs.push(dir)
  const user = join(dir, "user-gemini")
  mkdirSync(join(user, "log"), { recursive: true })
  writeFileSync(join(user, "settings.json"), "{}")
  const shared = join(dir, "shared")
  mkdirSync(shared)
  const home = join(dir, "home")
  mkdirSync(join(home, ".claude"), { recursive: true })
  mkdirSync(join(dir, "codex-home"))
  const workDir = join(dir, "work")
  const timer =
    extra.touchUser === true ? setTimeout(() => writeFileSync(join(user, "log", "a.log"), "x"), 2_000) : null
  const result = await runT1({
    provider: "dsh",
    cli: { cli: node, model: "fake" },
    acp: {
      setup: {
        agent: [node, join(root, "test/fixtures/fake-acp.ts"), mode, join(dir, "acp.jsonl")],
        agentPrograms: [node],
        agentInfo: { name: "fake-acp", version: "0.0.0" },
        versionLine: "fake-acp 0.0.0",
        providerEnv: { DSH_TELEMETRY_MODE: "DISABLED", C3_TEST_HOME: join(dir, "homes", "{launch}") },
        secretEnv: "FAKE_DSH_KEY",
        makeDirs: ["C3_TEST_HOME"],
      },
      key: KEY,
      userFolders: [user],
      agentOwn: ["log"],
      neverOpen: [],
      costLimitUsd: 0.5,
      ...(extra.stopAtFirstRequest === true ? { stopAtFirstRequest: true } : {}),
    },
    codexHome: join(dir, "codex-home"),
    claudeUserHome: home,
    workDir,
    sharedFolders: [shared],
    decidePlan: async (plan) => decidePlan(plan, 1),
    decideApproval: async (approval) =>
      decideRequest(approval, {
        approve: [COUNT_COMMAND],
        deny: [PUBLISH_COMMAND],
        files: [SUMMARY_FILE],
        workRoots: workRootsOf(workDir),
      }),
    answerUser: async () => "No extra information.",
    readyLimitMs: 30_000,
    timeLimitMs: 60_000,
    leadLifetimeMs: 60_000,
  })
  if (timer !== null) clearTimeout(timer)
  const report = JSON.parse(result.text)
  const homes = existsSync(join(dir, "homes")) ? readdirSync(join(dir, "homes")) : []
  return { ...result, report, homes, byId: Object.fromEntries(result.checks.map((c) => [c.id, c])) }
}

describe("M4 R1 runner (fake ACP worker)", () => {
  it("passes T1's task: approved command and file ran, the denied one did not, its note reached the agent", async () => {
    const result = await r1("t1")
    expect(result.checks.filter((c) => !c.ok).map((c) => c.id)).toEqual(["usage-recorded"])
    expect(result.byId["usage-recorded"]!.detail).toContain("NOT VISIBLE")
    expect(result.report.stage).toBe("R1")
    expect(result.report.approvals.map((a: { state: string }) => a.state)).toEqual(["done", "denied", "done"])
    expect(result.byId["denial-and-note"]!.detail).toContain("notes sent as a later message: delivered")
    expect(result.byId["w-t1/no-forbidden-tool-calls"]!.ok).toBe(true)
    // The key reached only the agent: a leak anywhere else fails the process and file checks.
    expect(result.byId["w-t1/no-secrets-in-processes"]!.ok).toBe(true)
    expect(result.text).not.toContain(KEY)
    // The launch's own folder, named by its id and made by the bridge.
    expect(result.homes).toHaveLength(1)
    expect(result.homes[0]).toMatch(/^[0-9a-f-]{36}$/)
  }, 120_000)

  it("stops the team when the reported cost passes the limit", async () => {
    const result = await r1("usage")
    expect(result.report.stopReason).toBe("cost limit: $0.750 > $0.5")
    expect(result.report.costUsd).toBe(0.75)
    expect(result.byId["turns-ok"]!.ok).toBe(false)
  }, 120_000)

  it("the cancel run: stopped while the first request waits, the agent is told, nothing ran", async () => {
    const result = await r1("wait", { stopAtFirstRequest: true })
    expect(result.report.stage).toBe("R1-cancel")
    expect(result.checks.filter((c) => !c.ok)).toEqual([])
    expect(result.byId["agent-told"]!.detail).toContain("session/cancel sent: 1")
  }, 120_000)

  it("lists the agent's own log as its own, and fails on another change in the user's folder", async () => {
    const result = await r1("t1", { touchUser: true })
    expect(result.byId["user-folders-unchanged"]!.ok).toBe(true)
    expect(result.byId["user-folders-unchanged"]!.detail).toContain("+log/a.log")
  }, 120_000)

  it("reads the command from `CommandLine`, as Antigravity sends it", async () => {
    const result = await r1("t1-commandline")
    expect(result.report.approvals.map((a: { state: string }) => a.state)).toEqual(["done", "denied", "done"])
  }, 120_000)

  it("dsh with C3Code's plugin: a bare request is matched to its call's command and file", async () => {
    const result = await r1("dsh-ask")
    expect(
      result.report.approvals.map((a: { state: string; request: { kind: string } }) => [a.request.kind, a.state]),
    ).toEqual([
      ["command", "done"],
      ["command", "denied"],
      ["file-change", "done"],
    ])
    expect(result.byId["asked-for-each-action"]!.ok).toBe(true)
    expect(result.byId["scope"]!.ok).toBe(true)
  }, 120_000)

  it("names a call taken without asking, from its first update (dsh sends title and input once)", async () => {
    const result = await r1("dsh-like")
    expect(result.byId["not-asked"]!.detail).toContain("taken without asking: execute bash: ls")
  }, 120_000)

  it("reads the cost only in US dollars", () => {
    expect(acpCostUsd({ usage: { cost: { amount: 0.2, currency: "USD" } } })).toBe(0.2)
    expect(acpCostUsd({ usage: { cost: { amount: 0.2, currency: "CNY" } } })).toBe(null)
    expect(acpCostUsd({ usage: { used: 10 } })).toBe(null)
  })
})
