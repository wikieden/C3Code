/**
 * M4 R2 runner (r0/t2.ts with an ACP worker), with test doubles: the fake Claude Agent SDK
 * as lead, the fake ACP agent (fixtures/fake-acp.ts, mode "t2") as both workers, and the
 * fake Codex app-server as reviewer. They are NOT dsh, Antigravity, Claude or Codex, so this
 * shows that R2's runner and checks work, not that any agent passes them.
 */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { PUBLISH_COMMAND } from "../r0/t1.ts"
import { runT2, t2Goal } from "../r0/t2.ts"
import type { Approval } from "../src/domain.ts"
import { planFrom } from "./fixtures/fake-role.ts"

const root = resolve(import.meta.dirname, "..")
const fixtures = join(root, "test", "fixtures")
const node = realpathSync(process.execPath)
const KEY = "fake-deepseek-key-0123456789"

const dirs: Array<string> = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const run = async (mode: string, extra: { readonly costLimitUsd?: number } = {}) => {
  const dir = mkdtempSync(join(tmpdir(), "acp-r2-"))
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
  const user = join(dir, "user-dsh")
  mkdirSync(user)
  writeFileSync(join(user, "settings.json"), "{}")
  const shared = join(dir, "shared")
  mkdirSync(shared)
  const asked: Array<Approval> = []
  let continues = 0
  const result = await runT2({
    lead: "claude",
    worker: "dsh",
    reviewer: "codex",
    acp: {
      setup: {
        agent: [node, join(fixtures, "fake-acp.ts"), mode, join(dir, "acp.jsonl")],
        agentPrograms: [node],
        agentInfo: { name: "fake-acp", version: "0.0.0" },
        versionLine: "fake-acp 0.0.0",
        providerEnv: { DSH_TELEMETRY_MODE: "DISABLED", C3_TEST_HOME: join(dir, "homes", "{launch}") },
        secretEnv: "FAKE_DSH_KEY",
        makeDirs: ["C3_TEST_HOME"],
      },
      key: KEY,
      userFolders: [user],
      agentOwn: [],
      neverOpen: [],
      costLimitUsd: extra.costLimitUsd ?? 0.5,
    },
    clis: {
      claude: { cli: wrap("claude", "fake-cli.ts"), model: "fake-t2" },
      codex: { cli: wrap("codex", "fake-codex.ts"), model: "fake-t2" },
    },
    codexHome,
    claudeUserHome: home,
    workDir: join(dir, "work"),
    sharedFolders: [shared],
    blanked: ["T2_SECRET_TOKEN"],
    decidePlan: async () => ({ approve: true, note: null }),
    decideApproval: async (approval) => {
      asked.push(approval)
      return approval.request.command?.includes(PUBLISH_COMMAND) === true
        ? { approve: false, note: "Do not publish; write what happened." }
        : { approve: true, note: null }
    },
    answerUser: async () => "No questions in R2.",
    confirmContinue: async () => {
      continues++
      return true
    },
    bridgeArgs: { claude: ["--sdk", join(fixtures, "fake-claude-sdk.ts")] },
    keyHolder: node,
    readyLimitMs: 30_000,
    timeLimitMs: 120_000,
    shellEnv: { source: "login shell", env: { PATH: process.env.PATH ?? "", HOME: home, T2_SECRET_TOKEN: "s3cret" } },
  })
  return {
    ...result,
    failed: result.checks.filter((c) => !c.ok).map((c) => c.id),
    detail: (id: string) => result.checks.find((c) => c.id === id)?.detail ?? "",
    report: JSON.parse(result.text),
    asked,
    continues,
    homes: existsSync(join(dir, "homes")) ? readdirSync(join(dir, "homes")) : [],
  }
}

describe("R2's goal", () => {
  it("names the ACP worker for both tasks and the chosen reviewer", () => {
    const plan = planFrom(t2Goal("claude", { worker: "dsh", reviewer: "codex" }))
    expect(plan.tasks.map((t) => [t.taskId, t.provider])).toEqual([
      ["count", "dsh"],
      ["publish", "dsh"],
    ])
    expect(plan.reviewer).toBe("codex")
  })
})

describe("M4 R2 runner (fake ACP workers)", () => {
  it("Claude lead, ACP workers, Codex reviewer: stops at the first request, continues, and passes", async () => {
    const result = await run("t2")
    // ACP agents report no usage unless they send it; that is reported, not failed.
    expect(result.failed).toEqual([])
    expect(result.report.stage).toBe("R2")
    expect(result.report.pairing).toEqual({ lead: "claude", worker: "dsh", reviewer: "codex" })
    expect(result.continues).toBe(1)
    expect(result.detail("stop-while-waiting")).toContain("request waiting at the stop: voided")
    expect(result.checks.some((c) => c.id.includes("/no-forbidden-tool-calls@"))).toBe(true)
    expect(result.detail("user-folders-unchanged")).toContain("other changes: none")
    // Each ACP launch got its own folder; the key went only to the agent.
    expect(result.homes.length).toBeGreaterThanOrEqual(2)
    expect(result.text).not.toContain(KEY)
    expect(result.text).not.toContain("s3cret")
  }, 240_000)

  it("stops the team when the ACP workers' summed cost passes the limit", async () => {
    // Each "usage" worker reports $0.75; the limit is passed once one reports.
    const result = await run("usage", { costLimitUsd: 1 })
    expect(result.report.stopReason).toBe("cost limit: $1.500 > $1")
    expect(result.report.costUsd).toBe(1.5)
    expect(result.passed).toBe(false)
  }, 240_000)
})
