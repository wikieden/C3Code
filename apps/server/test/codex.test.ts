/**
 * M5 pass criterion 6, the startup half: Codex's `account/read` no longer holds back
 * `thread/start`, but the agent is not ready until it has an answer, and a failed answer
 * still fails the start. The stop half (no `DELETE returned HTTP 401`) is in e2e.test.ts
 * and access.test.ts. The real bridge runs with the fake Codex; no model runs.
 */
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { World } from "./harness.ts"
import { realBridges } from "./realBridges.ts"

let world: World | null = null
const dirs: Array<string> = []
afterEach(async () => {
  await world?.cleanup()
  world = null
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const startLead = async (model: string) => {
  const dir = mkdtempSync(join(tmpdir(), "c3-codex-"))
  dirs.push(dir)
  const bridges = realBridges(dir)
  world = new World({ plan: { tasks: [], reviewer: null } })
  await world.start({ readyTimeoutMs: 30_000, extraProviders: { codex: bridges.codex(model) } })
  await world.user({ _tag: "CreateTeam", goal: "Made-up goal.", lead: "codex" })
  return bridges
}

describe("criterion 6: Codex startup", () => {
  it("starts the thread before the account is read, and is ready only after it", async () => {
    const bridges = await startLead("fake-slow-account")
    const team = await world!.untilTeam("the lead to be ready", (t) => t.agents.lead?.ready === true)
    const report = bridges.report(team.agents.lead!.launchId!)
    expect(report.threadStartAt).toBeLessThan(report.accountReadAt)
    expect(report.accountReadAt).toBeLessThanOrEqual(report.readyAt)
    // The fake waits 2 s to answer account/read; the thread started well before that.
    expect(report.accountReadAt - report.threadStartAt).toBeGreaterThan(1_000)
  }, 60_000)

  it("does not become ready when the account cannot be read", async () => {
    const bridges = await startLead("fake-account-error")
    // The bridge tries account/read again after 2, 5, 10 and 20 s before it gives up.
    const team = await world!.until(
      "the start to fail",
      async () => {
        const t = await world!.team()
        return t.status === "stopped" || t.faults.length > 0 || t.agents.lead?.process === "interrupted" ? t : null
      },
      55_000,
    )
    expect(team.agents.lead!.ready).toBe(false)
    // The bridge writes its report as it exits, which can be a moment after the team shows the failure.
    const report = await world!.until("the bridge's report", () => {
      try {
        return bridges.report(team.agents.lead!.launchId!)
      } catch {
        return null
      }
    })
    expect(report.readyAt).toBeUndefined()
  }, 70_000)
})
