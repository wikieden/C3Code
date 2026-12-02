/**
 * R0 with test doubles: a fake `codex app-server` and a fake Claude Agent SDK.
 * They follow the published shapes but are NOT the real CLIs, so these tests show
 * that R0's own checks work, not that Claude or Codex pass them.
 */
import { spawn } from "node:child_process"
import { randomBytes } from "node:crypto"
import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { evaluate, type Observed, type RealProvider, runR0 } from "../r0/r0.ts"
import { scanFiles, scanProcess } from "../r0/scan.ts"
import { claude, CODEX_DENIALS, CODEX_UNSUPPORTED, codex } from "../src/realAdapters.ts"
import { pause, World } from "./harness.ts"

const fixtures = resolve(import.meta.dirname, "fixtures")
const schemaDir = resolve(import.meta.dirname, "../../results/codex-schema-0.172.0/stable")
const KEY = `sk-test-${randomBytes(24).toString("hex")}`
const node = realpathSync(process.execPath)

const dirs: Array<string> = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const run = async (provider: RealProvider, model: string) => {
  const dir = mkdtempSync(join(tmpdir(), "r0-test-"))
  dirs.push(dir)
  const cli = join(dir, "cli")
  const fixture = join(fixtures, provider === "codex" ? "fake-codex.ts" : "fake-cli.ts")
  writeFileSync(cli, `#!/bin/sh\nexec "${process.execPath}" "${fixture}" "$@"\n`)
  chmodSync(cli, 0o755)
  const workDir = join(dir, "work")
  const result = await runR0({
    provider,
    cli,
    model,
    apiKey: KEY,
    workDir,
    keyHolder: node,
    readyLimitMs: 15_000,
    bridgeArgs: provider === "claude" ? ["--sdk", join(fixtures, "fake-claude-sdk.ts")] : [],
  })
  const ok = Object.fromEntries(result.checks.map((c) => [c.id, c.ok]))
  return { ...result, ok, report: JSON.parse(result.text), workLeft: existsSync(workDir) }
}

const failed = (result: Awaited<ReturnType<typeof run>>) => result.checks.filter((c) => !c.ok).map((c) => c.id)

describe("R0 with a fake Codex app-server", () => {
  it("passes every check when everything is as planned", async () => {
    const result = await run("codex", "fake-ok")
    expect(failed(result)).toEqual([])
    expect(result.passed).toBe(true)
    expect(result.report.events).not.toContain("TurnSending")
    expect(result.text).not.toContain(KEY)
    expect(result.workLeft).toBe(false)
  }, 60_000)

  it("fails when Codex uses a ChatGPT sign-in", async () => {
    expect(failed(await run("codex", "fake-chatgpt"))).toEqual(["uses-api-key"])
  }, 60_000)

  it("finds the C3Code credential saved in a session file", async () => {
    const result = await run("codex", "fake-leak-file")
    expect(failed(result)).toEqual(["no-secrets-in-files"])
    expect(result.checks.find((c) => c.id === "no-secrets-in-files")!.detail).toContain("c3-token")
  }, 60_000)

  it("stops the team on an unknown notification, before it is ready", async () => {
    const result = await run("codex", "fake-unknown")
    expect(failed(result)).toContain("ready")
    expect(result.report.events).toContain("TeamFaulted")
    expect(result.ok.stopped).toBe(true)
  }, 60_000)

  it("refuses an approval request, saving the refusal first", async () => {
    const result = await run("codex", "fake-approval")
    expect(failed(result)).toEqual([])
    expect(result.report.events).toContain("ApprovalDenied")
  }, 60_000)

  it("fails when another MCP server is present", async () => {
    const result = await run("codex", "fake-extra-server")
    expect(failed(result)).toEqual(expect.arrayContaining(["ready", "only-c3code-tools"]))
  }, 60_000)

  it("fails when Codex does not apply a setting", async () => {
    const result = await run("codex", "fake-config-ignored")
    expect(failed(result)).toEqual(["settings-applied"])
  }, 60_000)
})

describe("R0 with a fake Claude Agent SDK", () => {
  it("passes every check when everything is as planned", async () => {
    const result = await run("claude", "fake-ok")
    expect(failed(result)).toEqual([])
    expect(result.report.bridge.settings.tools).toEqual([])
    expect(result.text).not.toContain(KEY)
    expect(result.workLeft).toBe(false)
  }, 60_000)

  it("fails when Claude Code uses a subscription sign-in", async () => {
    expect(failed(await run("claude", "fake-subscription"))).toEqual(["uses-api-key"])
  }, 60_000)

  it("fails when another MCP server is present", async () => {
    expect(failed(await run("claude", "fake-extra-server"))).toEqual(
      expect.arrayContaining(["ready", "only-c3code-tools"]),
    )
  }, 60_000)

  it("finds the C3Code credential in the CLI's arguments", async () => {
    const result = await run("claude", "fake-token-in-args")
    expect(failed(result)).toContain("no-secrets-in-processes")
    expect(result.report.bridge.spawn.argsContainToken).toBe(true)
    expect(result.text).not.toMatch(/Bearer [A-Za-z0-9_-]{20,}/)
  }, 60_000)
})

const signals = (message: unknown) => codex().decode(JSON.stringify({ kind: "rpc", message }))
const decodeClaude = (value: unknown) => claude().decode(JSON.stringify(value))

const reply = (message: unknown) => {
  const first = signals(message)[0]
  return first?.type === "approval" ? JSON.parse(first.reply).message : null
}

describe("Codex adapter refusals", () => {
  it("refuses each approval request in the shape Codex expects", () => {
    expect(reply({ id: 1, method: "item/commandExecution/requestApproval", params: {} })).toEqual({
      id: 1,
      result: { decision: "decline" },
    })
    expect(reply({ id: "a", method: "item/permissions/requestApproval", params: {} })).toEqual({
      id: "a",
      result: { permissions: {}, scope: "turn" },
    })
    expect(reply({ id: 2, method: "execCommandApproval", params: {} }).result.decision.denied.rejection).toBeTypeOf(
      "string",
    )
    expect(signals({ id: 3, method: "item/fileChange/requestApproval" })).toHaveLength(1)
  })

  it("answers a request it cannot handle safely, then stops the team", () => {
    const out = signals({ id: 4, method: "item/tool/requestUserInput", params: {} })
    expect(out.map((s) => s.type)).toEqual(["approval", "fault"])
    expect(out[1]).toEqual({ type: "fault", reason: "unsupported-request" })
    expect(signals({ id: 5, method: "something/new" }).map((s) => s.type)).toEqual(["approval", "fault"])
  })

  it("ignores only listed notifications, and treats turn messages as unexpected", () => {
    expect(signals({ method: "mcpServer/startupStatus/updated", params: {} })).toEqual([])
    expect(signals({ method: "turn/started", params: {} })).toEqual([{ type: "fault", reason: "unexpected-turn" }])
    expect(signals({ method: "item/agentMessage/delta" })).toEqual([{ type: "fault", reason: "unexpected-turn" }])
    expect(signals({ method: "remoteControl/status/changed" })).toEqual([{ type: "fault", reason: "unknown-message" }])
    expect(signals({ id: 9, result: {} })).toEqual([{ type: "fault", reason: "unknown-message" }])
  })

  it.skipIf(!existsSync(schemaDir))("covers every request in Codex 0.172.0's stable schema", () => {
    const schema = JSON.parse(readFileSync(join(schemaDir, "ServerRequest.json"), "utf8"))
    const methods = (schema.oneOf as Array<any>).map((o) => o.properties.method.enum[0] as string).toSorted()
    expect([...Object.keys(CODEX_DENIALS), ...Object.keys(CODEX_UNSUPPORTED)].toSorted()).toEqual(methods)
    const client = JSON.parse(readFileSync(join(schemaDir, "ClientRequest.json"), "utf8"))
    const stable = new Set((client.oneOf as Array<any>).map((o) => o.properties.method.enum[0] as string))
    // The bridge uses only these, all from the stable API.
    for (const method of ["initialize", "account/read", "config/read", "thread/start", "mcpServerStatus/list"]) {
      expect(stable.has(method)).toBe(true)
    }
  })
})

describe("Claude adapter", () => {
  it("denies a tool, treats turn messages as unexpected and anything else as unknown", () => {
    const [approval] = decodeClaude({ kind: "can-use-tool", id: "x" })
    expect(approval?.type === "approval" && JSON.parse(approval.reply)).toEqual({
      kind: "permission",
      id: "x",
      behavior: "deny",
    })
    expect(decodeClaude({ kind: "sdk", message: { type: "assistant" } })).toEqual([
      { type: "fault", reason: "unexpected-turn" },
    ])
    expect(decodeClaude({ kind: "sdk", message: { type: "new_kind" } })).toEqual([
      { type: "fault", reason: "unknown-message" },
    ])
    expect(decodeClaude({ kind: "other" })).toEqual([{ type: "fault", reason: "unknown-message" }])
  })
  it("never passes the API key to a simulated agent", () => {
    const hello = { mcpUrl: "u", token: "t", role: "lead", resume: null, secret: KEY }
    expect(claude().hello(hello)).toContain(KEY)
    expect(codex().hello(hello)).toContain(KEY)
  })
})

describe("secret scanning", () => {
  it("finds a secret in another program's arguments or environment", async () => {
    const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 20000)", KEY], {
      env: { PATH: "/usr/bin:/bin", HIDDEN: KEY },
      stdio: "ignore",
    })
    try {
      await pause(300)
      const found = await scanProcess(child.pid!, [{ name: "api-key", value: KEY }])
      expect(found).toMatchObject({ readable: true, inArgs: ["api-key"], inEnv: ["api-key"], program: node })
    } finally {
      child.kill("SIGKILL")
    }
  })

  it("finds a secret in a file", () => {
    const dir = mkdtempSync(join(tmpdir(), "r0-scan-"))
    dirs.push(dir)
    writeFileSync(join(dir, "a.db"), Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from(KEY)]))
    writeFileSync(join(dir, "b.txt"), "nothing here")
    const out = scanFiles(dir, [{ name: "api-key", value: KEY }])
    expect(out).toEqual({ files: 2, found: [{ path: "a.db", secrets: ["api-key"] }], unreadable: [] })
  })

  it("allows the API key only in the CLI's own environment", () => {
    const base: Observed = {
      provider: "codex",
      cliProgram: "/bin/cli",
      lead: null,
      events: [],
      bridge: null,
      processes: [
        { pid: 1, program: "/bin/cli", inArgs: [], inEnv: ["api-key"], readable: true },
        { pid: 2, program: "/bin/node", inArgs: [], inEnv: ["api-key"], readable: true },
      ],
      files: { files: 0, found: [], unreadable: [] },
      finalCheck: "exited",
    }
    const result = evaluate(base).find((c) => c.id === "no-secrets-in-processes")!
    expect(result.ok).toBe(false)
    expect(result.detail).toContain("pid 2")
    expect(result.detail).not.toContain("pid 1")
  })
})

describe("a provider without a program", () => {
  let world: World | null = null
  afterEach(() => world?.cleanup())
  it("ends its agent at once, and starts nothing", async () => {
    world = await new World({ plan: { tasks: [], reviewer: null } as never }).start()
    await world.user({ _tag: "CreateTeam", goal: "try a provider that is not configured", lead: "claude" })
    const team = await world.untilTeam("the lead to end", (t) => Object.values(t.agents)[0]?.process === "interrupted")
    const lead = Object.values(team.agents)[0]!
    expect(lead.detail).toBe("no program is configured for this provider")
    expect(lead.pid).toBeNull()
  })
})
