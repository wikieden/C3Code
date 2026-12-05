/**
 * M4 R0 runner for ACP agents (r0/acp.ts), with the fake ACP agent (fixtures/fake-acp.ts)
 * in place of dsh or Antigravity: the real server, bridge, SDK, processes and file scans.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { forbiddenIn, runAcpR0, splitChanges } from "../r0/acp.ts"
import { snapshotFolder } from "../src/outsideCheck.ts"

const root = resolve(import.meta.dirname, "..")
const dirs: Array<string> = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})
const temp = (name: string) => {
  const dir = mkdtempSync(join(tmpdir(), name))
  dirs.push(dir)
  return dir
}

const r0 = async (mode: string, userFolder?: string) => {
  const user = userFolder ?? temp("acp-r0-user-")
  writeFileSync(join(user, "settings.json"), "{}")
  const logs = temp("acp-r0-log-")
  const result = await runAcpR0({
    provider: "dsh",
    agent: [process.execPath, join(root, "test/fixtures/fake-acp.ts"), mode, join(logs, "acp.jsonl")],
    agentPrograms: [realpathSync(process.execPath)],
    agentInfo: { name: "fake-acp", version: "0.0.0" },
    workDir: temp("acp-r0-work-"),
    providerEnv: { DSH_TELEMETRY_MODE: "DISABLED" },
    userFolders: [user],
    sharedFolders: [],
    readyLimitMs: 30_000,
  })
  return { ...result, byId: Object.fromEntries(result.checks.map((c) => [c.id, c])) }
}

describe("M4 R0 runner (fake ACP agent)", () => {
  it("passes with HTTP MCP: session opened, nothing turned, session closed, nothing left", async () => {
    const result = await r0("ok")
    expect(result.checks.filter((c) => !c.ok)).toEqual([])
    expect(result.byId["session-with-c3code-tools"]!.detail).toContain("through HTTP")
    expect(result.byId["session-closed"]!.detail).toContain("session/close: closed")
    expect(result.text).toContain('"setForAgent"')
  }, 60_000)

  it("passes through the stdio forwarder, naming its credential in its environment", async () => {
    const result = await r0("stdio-mcp")
    expect(result.checks.filter((c) => !c.ok)).toEqual([])
    expect(result.byId["session-with-c3code-tools"]!.detail).toContain("stdio forwarder")
    expect(result.byId["no-secrets-in-processes"]!.detail).toContain("known limitation")
  }, 60_000)

  it("waits for an agent that is slow to close its session before signalling it", async () => {
    const result = await r0("slow-close")
    expect(result.checks.filter((c) => !c.ok)).toEqual([])
    expect(result.byId["session-closed"]!.detail).toContain("session/close: closed")
  }, 60_000)

  it("reports a change in the user's folder", async () => {
    const user = temp("acp-r0-user-")
    // The fake writes nothing there; a file added during the run stands in for an agent's cache.
    const timer = setTimeout(() => writeFileSync(join(user, "cache.json"), "{}"), 1_500)
    const result = await r0("ok", user)
    clearTimeout(timer)
    expect(result.byId["user-folders-unchanged"]!.ok).toBe(false)
    expect(result.byId["user-folders-unchanged"]!.detail).toContain("+cache.json")
  }, 60_000)

  it("fails when the agent lists a schedule command", async () => {
    const result = await r0("lists-schedule")
    expect(result.byId["nothing-forbidden-listed"]!.ok).toBe(false)
    expect(result.byId["nothing-forbidden-listed"]!.detail).toContain("schedule")
  }, 60_000)
})

describe("M4 R0 checks (pure)", () => {
  it("finds forbidden features by key or text", () => {
    expect(forbiddenIn({ configOptions: [{ id: "model", value: "flash" }] }, "s")).toEqual([])
    expect(forbiddenIn({ plugins: { swarm: true } }, "s")).toEqual(["s.plugins.swarm (key)"])
    expect(forbiddenIn([{ name: "web_search" }], "u")).toEqual(["u[0].name: web_search"])
  })

  it("separates the agent's own logs from other changes", () => {
    const dir = temp("acp-r0-split-")
    mkdirSync(join(dir, "app", "log"), { recursive: true })
    const before = snapshotFolder(dir)
    writeFileSync(join(dir, "app", "log", "a.log"), "x")
    writeFileSync(join(dir, "settings.json"), "{}")
    const changes = splitChanges(before, snapshotFolder(dir), ["app/log"])
    expect(changes.agentOwn).toEqual(["+app/log/a.log"])
    expect(changes.other).toEqual(["+settings.json"])
  })
})
