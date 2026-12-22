/**
 * v0.1.2: Claude Code in chat ended a turn after 10 model calls, and a session at an estimated
 * $0.50. Both were left from the first test runs, and stopped real tasks halfway. The real
 * bridge with a stand-in for the SDK, which keeps those limits when the bridge sets them.
 * The same run checks what the bridge gives Claude Code: its own prompt, the project's
 * instructions, and the web, but none of the project's settings.
 */
import { execFileSync } from "node:child_process"
import { globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, expect, it } from "vitest"
import { pause, World } from "./harness.ts"
import { makeT2Repo, realBridges, t2Goal } from "./realBridges.ts"

let world: World | undefined
const dirs: Array<string> = []
afterEach(async () => {
  await world?.cleanup()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

it("a worker with the project's instructions finishes its task in one turn of more than 50 model calls", async () => {
  const dir = mkdtempSync(join(tmpdir(), "c3-long-"))
  const repo = makeT2Repo(mkdtempSync(join(tmpdir(), "c3-long-repo-")))
  dirs.push(dir, repo)
  writeFileSync(join(repo, "CLAUDE.md"), "Say PROJECT-RULE.\n")
  mkdirSync(join(repo, ".claude"))
  writeFileSync(join(repo, ".claude/settings.json"), '{"permissions":{"allow":["Bash","WebFetch"]}}')
  const git = (...args: Array<string>) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd: repo })
  git("add", ".")
  git("commit", "-q", "-m", "rules")
  const w = (world = new World({ plan: { tasks: [], reviewer: null } }))
  await w.start({
    access: "worker-tools",
    repo,
    readyTimeoutMs: 30_000,
    extraProviders: { claude: realBridges(dir).claude("fake-t2-long") },
  })
  await w.user({ _tag: "CreateTeam", goal: t2Goal("claude", "claude"), lead: "claude" })
  const { pending, git: checked } = await w.untilTeam(
    "the plan",
    (t) => t.pending !== null && t.git?.inspection?.version === t.pending.version,
    40_000,
  )
  const acknowledged = [...new Set(checked!.inspection!.warnings.map((warning) => warning.kind))]
  await w.user({ _tag: "DecidePlan", version: pending!.version, approve: true, note: null, acknowledged })
  let given: ReadonlyArray<Record<string, any>> = []
  const deadline = Date.now() + 60_000
  for (;;) {
    const team = await w.team()
    const workers = Object.values(team.agents).filter((a) => a.role === "worker")
    expect(workers.map((a) => a.paused)).toEqual(workers.map(() => null))
    if (given.length < 3) {
      // The lead and both workers.
      given = globSync(join(dir, "homes/*/options.json")).map((path) => JSON.parse(readFileSync(path, "utf8")))
    }
    if (Object.keys(team.results).length === 2) break
    if (Date.now() > deadline) throw new Error(`no results:\n${JSON.stringify(team, null, 1)}`)
    for (const a of team.approvals.filter((x) => x.state === "pending")) {
      await w.user({ _tag: "DecideApproval", approvalId: a.id, approve: true, note: null })
    }
    await pause(100)
  }
  const workers = given.filter((o) => o.tools.length > 0)
  expect(given).toHaveLength(3)
  expect(workers).toHaveLength(2)
  for (const options of workers) {
    expect(options.systemPrompt).toMatchObject({ type: "preset", preset: "claude_code" })
    expect(options.systemPrompt.append).toMatch(/^You are a worker[\s\S]*WebSearch[\s\S]*Say PROJECT-RULE\./)
    expect(options.tools).toEqual(["Glob", "Grep", "Read", "Bash", "Edit", "Write", "WebFetch", "WebSearch"])
    expect(options.settings.permissions).toEqual({ ask: ["Bash", "Edit", "Write", "WebFetch", "WebSearch"] })
    expect(options).toMatchObject({ settingSources: [], skills: [], autoMemoryOff: "1" })
  }
  expect(given.find((o) => o.tools.length === 0)!.systemPrompt).toMatch(/^You are the lead/)
}, 120_000)
