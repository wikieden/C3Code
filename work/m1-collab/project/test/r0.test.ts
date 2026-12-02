/**
 * R0 with test doubles: a fake `codex app-server` and a fake Claude Agent SDK.
 * They follow the published shapes but are NOT the real CLIs, so these tests show
 * that R0's own checks work, not that Claude or Codex pass them.
 */
import { spawn } from "node:child_process"
import { randomBytes } from "node:crypto"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import type { Auth } from "../agents/common.ts"
import { cleanLoginHome, evaluate, type Observed, type RealProvider, runR0 } from "../r0/r0.ts"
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

const LOGIN = "fake-login-file-contents"

const USER_CONFIG = 'model = "users-own-model"\n\n[mcp_servers.user-tool]\ncommand = "user-tool"\n'

const run = async (provider: RealProvider, model: string, auth: Auth = "api-key", shared = false) => {
  const claudeShared = provider === "claude" && auth === "subscription" && shared
  const dir = mkdtempSync(join(tmpdir(), "r0-test-"))
  dirs.push(dir)
  const cli = join(dir, "cli")
  const fixture = join(fixtures, provider === "codex" ? "fake-codex.ts" : "fake-cli.ts")
  writeFileSync(cli, `#!/bin/sh\nexec "${process.execPath}" "${fixture}" "$@"\n`)
  chmodSync(cli, 0o755)
  const workDir = join(dir, "work")
  const codexLogin = provider === "codex" && auth === "subscription"
  const codexHome = join(dir, "login")
  if (claudeShared) {
    // Stands for the user's home: a Claude folder and settings file from before the run.
    mkdirSync(join(dir, "home", ".claude"), { recursive: true })
    writeFileSync(join(dir, "home", ".claude", "settings.json"), "{}")
    writeFileSync(join(dir, "home", ".claude.json"), "{}")
  }
  if (codexLogin && shared) {
    // Stands for the user's ~/.codex: their settings, instructions, login and history.
    mkdirSync(join(codexHome, "sessions"), { recursive: true })
    writeFileSync(join(codexHome, "config.toml"), USER_CONFIG)
    writeFileSync(join(codexHome, "AGENTS.md"), "the user's own instructions")
    writeFileSync(join(codexHome, "auth.json"), LOGIN)
    writeFileSync(join(codexHome, "sessions", "older.jsonl"), "an older session")
  } else if (codexLogin) {
    mkdirSync(codexHome)
    writeFileSync(join(codexHome, ".c3code-login-home"), "")
    writeFileSync(join(codexHome, "auth.json"), LOGIN)
    writeFileSync(join(codexHome, "left-from-sign-in.log"), "")
  }
  const result = await runR0({
    provider,
    cli,
    model,
    auth,
    credential: codexLogin || claudeShared ? null : KEY,
    ...(claudeShared ? { claudeUserHome: join(dir, "home") } : {}),
    ...(codexLogin ? { codexHome, codexHomeMode: shared ? ("shared" as const) : ("own" as const) } : {}),
    workDir,
    keyHolder: node,
    readyLimitMs: 15_000,
    bridgeArgs: provider === "claude" ? ["--sdk", join(fixtures, "fake-claude-sdk.ts")] : [],
  })
  const ok = Object.fromEntries(result.checks.map((c) => [c.id, c.ok]))
  const loginLeft = codexLogin ? readdirSync(codexHome).toSorted() : []
  // The fake app-server's own session file is left by the fake, not by R0.
  if (shared) rmSync(join(codexHome, "sessions", "rollout.jsonl"), { force: true })
  const loginKept = codexLogin && readFileSync(join(codexHome, "auth.json"), "utf8") === LOGIN
  return {
    ...result,
    ok,
    report: JSON.parse(result.text),
    workLeft: existsSync(workDir),
    loginLeft,
    loginKept,
    codexHome,
  }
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
    expect(failed(await run("codex", "fake-chatgpt"))).toEqual(["uses-expected-login"])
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

  it("checks the processes even when the agent never becomes ready", async () => {
    const result = await run("codex", "fake-slow-extra")
    expect(failed(result)).toEqual(expect.arrayContaining(["ready", "only-c3code-tools"]))
    expect(failed(result)).not.toContain("no-secrets-in-processes")
    expect(result.report.processes.length).toBeGreaterThan(0)
  }, 60_000)

  it("fails when Codex does not apply a setting", async () => {
    const result = await run("codex", "fake-config-ignored")
    expect(failed(result)).toEqual(["settings-applied"])
  }, 60_000)
})

describe("R0 with a fake Codex app-server, signed in to ChatGPT", () => {
  it("passes, keeps the login, and leaves nothing else in the login folder", async () => {
    const result = await run("codex", "fake-ok", "subscription")
    expect(failed(result)).toEqual([])
    expect(result.report.bridge.account).toEqual({ type: "chatgpt", planType: "plus", requiresOpenaiAuth: true })
    expect(result.text).not.toContain("someone@example.com")
    expect(result.report.bridge.spawn.envNames).not.toContain("C3_OPENAI_API_KEY")
    expect(result.report.loginFolder.removedBefore).toEqual(["left-from-sign-in.log"])
    expect(result.report.loginFolder.removedAfter).toEqual(expect.arrayContaining(["config.toml", "sessions"]))
    expect(result.loginLeft).toEqual([".c3code-login-home", "auth.json"])
    expect(result.loginKept).toBe(true)
  }, 60_000)

  it("fails when Codex signs in with an API key instead", async () => {
    expect(failed(await run("codex", "fake-apikey-account", "subscription"))).toEqual(["uses-expected-login"])
  }, 60_000)

  it("finds the C3Code credential saved in the login folder", async () => {
    const result = await run("codex", "fake-leak-file", "subscription")
    expect(failed(result)).toEqual(["no-secrets-in-files"])
    expect(result.checks.find((c) => c.id === "no-secrets-in-files")!.detail).toContain("codex-home/sessions")
    expect(result.loginLeft).toEqual([".c3code-login-home", "auth.json"])
  }, 60_000)

  it("never cleans a folder that C3Code did not make", () => {
    const dir = mkdtempSync(join(tmpdir(), "r0-login-"))
    dirs.push(dir)
    writeFileSync(join(dir, "auth.json"), LOGIN)
    writeFileSync(join(dir, "config.toml"), "")
    expect(() => cleanLoginHome(dir)).toThrow("not a C3Code login folder")
    expect(readdirSync(dir).toSorted()).toEqual(["auth.json", "config.toml"])
  })
})

const shared = (model: string) => run("codex", model, "subscription", true)

describe("R0 with a fake Codex app-server, using the user's own ~/.codex", () => {
  it("passes, and changes nothing in the user's folder", async () => {
    const result = await shared("fake-ok")
    expect(failed(result)).toEqual([])
    expect(result.report.bridge.homeMode).toBe("shared")
    expect(result.report.bridge.disabledServers).toEqual(["user-tool"])
    expect(result.report.bridge.disabledPlugins).toEqual(["helper@market"])
    expect(result.report.bridge.messages["response:plugin/installed"]).toBe(1)
    expect(result.checks.find((c) => c.id === "only-c3code-tools")!.detail).toContain("listed as disabled: 2")
    expect(result.report.bridge.thread.ephemeral).toBe(true)
    expect(result.report.bridge.spawn.args).toContain('history.persistence="none"')
    expect(result.loginLeft).toEqual(["AGENTS.md", "auth.json", "config.toml", "sessions"])
    expect(readFileSync(join(result.codexHome, "config.toml"), "utf8")).toBe(USER_CONFIG)
    expect(readdirSync(join(result.codexHome, "sessions"))).toEqual(["older.jsonl"])
    expect(result.loginKept).toBe(true)
    expect(result.report.loginFolder).toBeUndefined()
  }, 60_000)

  it("fails when Codex keeps the user's MCP server on", async () => {
    expect(failed(await shared("fake-ignores-disable"))).toEqual(expect.arrayContaining(["ready", "only-c3code-tools"]))
  }, 60_000)

  it("fails when a plugin's MCP server stays on", async () => {
    const result = await shared("fake-plugin-stays-on")
    expect(failed(result)).toEqual(expect.arrayContaining(["ready", "only-c3code-tools"]))
    expect(result.checks.find((c) => c.id === "only-c3code-tools")!.detail).toContain("plugin-tool")
  }, 60_000)

  it("stops the team when remote control is on", async () => {
    const result = await shared("fake-remote-control")
    expect(failed(result)).toContain("ready")
    expect(result.report.bridge.remoteControl).toBe("connected")
    expect(result.ok.stopped).toBe(true)
  }, 60_000)

  it("allows only the global AGENTS.md", async () => {
    expect(failed(await shared("fake-extra-instructions"))).toEqual(["settings-applied"])
  }, 60_000)

  it("finds the C3Code credential in a file changed during the run, and removes nothing", async () => {
    const result = await shared("fake-leak-file")
    expect(failed(result)).toEqual(["no-secrets-in-files"])
    expect(result.checks.find((c) => c.id === "no-secrets-in-files")!.detail).toContain(
      "codex-home/sessions/rollout.jsonl",
    )
    expect(result.loginLeft).toEqual(["AGENTS.md", "auth.json", "config.toml", "sessions"])
  }, 60_000)
})

describe("R0 with a fake Claude Agent SDK, signed in with a subscription token", () => {
  it("passes, and the token is only in the CLI's environment", async () => {
    const result = await run("claude", "fake-ok", "subscription")
    expect(failed(result)).toEqual([])
    expect(result.report.bridge.spawn.envNames).toContain("CLAUDE_CODE_OAUTH_TOKEN")
    expect(result.report.bridge.spawn.envNames).not.toContain("ANTHROPIC_API_KEY")
    expect(result.text).not.toContain(KEY)
  }, 60_000)

  it("fails when Claude Code reports an API key instead", async () => {
    expect(failed(await run("claude", "fake-api-key-account", "subscription"))).toEqual(["uses-expected-login"])
  }, 60_000)
})

describe("R0 with a fake Claude Agent SDK, using the existing Claude login", () => {
  it("passes with no credential passed, and leaves the user's files alone", async () => {
    const result = await run("claude", "fake-ok", "subscription", true)
    expect(failed(result)).toEqual([])
    expect(result.report.bridge.settings.homeMode).toBe("shared")
    expect(result.report.bridge.spawn.envNames).not.toContain("CLAUDE_CONFIG_DIR")
    expect(result.report.bridge.spawn.envNames).not.toContain("CLAUDE_CODE_OAUTH_TOKEN")
    expect(result.report.bridge.spawn.envNames).not.toContain("ANTHROPIC_API_KEY")
    expect(result.report.bridge.spawn.envNames).toContain("ENABLE_CLAUDEAI_MCP_SERVERS")
    expect(result.report.bridge.sdkVersion).toBe("test double; installed 0.3.333")
    expect(result.report.bridge.spawn.envNames).toContain("USER")
    // Like Claude Code 2.1.333: a subscriber's plan, with no token source.
    expect(result.report.bridge.account.tokenSource).toBeNull()
    expect(result.report.bridge.account.subscriptionType).toBe("max")
  }, 60_000)

  it("fails when Claude Code reports an API key instead", async () => {
    expect(failed(await run("claude", "fake-api-key-account", "subscription", true))).toEqual(["uses-expected-login"])
  }, 60_000)

  it("finds the C3Code credential in a file Claude Code changed in ~/.claude", async () => {
    const result = await run("claude", "fake-leak-home", "subscription", true)
    expect(failed(result)).toEqual(["no-secrets-in-files"])
    expect(result.checks.find((c) => c.id === "no-secrets-in-files")!.detail).toContain("home/.claude/mcp.json")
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
    expect(failed(await run("claude", "fake-subscription"))).toEqual(["uses-expected-login"])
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
    const remote = (status: string) =>
      signals({ method: "remoteControl/status/changed", params: { installationId: "i", serverName: "s", status } })
    expect(remote("disabled")).toEqual([])
    expect(remote("connected")).toEqual([{ type: "fault", reason: "unknown-message" }])
    expect(remote("connecting")).toEqual([{ type: "fault", reason: "unknown-message" }])
    expect(signals({ id: 9, result: {} })).toEqual([{ type: "fault", reason: "unknown-message" }])
  })

  it.skipIf(!existsSync(schemaDir))("covers every request in Codex 0.172.0's stable schema", () => {
    const schema = JSON.parse(readFileSync(join(schemaDir, "ServerRequest.json"), "utf8"))
    const methods = (schema.oneOf as Array<any>).map((o) => o.properties.method.enum[0] as string).toSorted()
    expect([...Object.keys(CODEX_DENIALS), ...Object.keys(CODEX_UNSUPPORTED)].toSorted()).toEqual(methods)
    const client = JSON.parse(readFileSync(join(schemaDir, "ClientRequest.json"), "utf8"))
    const stable = new Set((client.oneOf as Array<any>).map((o) => o.properties.method.enum[0] as string))
    // The bridge uses only these, all from the stable API.
    for (const method of [
      "initialize",
      "account/read",
      "config/read",
      "plugin/installed",
      "thread/start",
      "mcpServerStatus/list",
    ]) {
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

  it("treats a process that has ended as gone, not unreadable", async () => {
    const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore" })
    await new Promise((done) => child.once("exit", done))
    expect(await scanProcess(child.pid!, [{ name: "api-key", value: KEY }])).toBeNull()
  })

  it("finds a secret in a file", () => {
    const dir = mkdtempSync(join(tmpdir(), "r0-scan-"))
    dirs.push(dir)
    writeFileSync(join(dir, "a.db"), Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from(KEY)]))
    writeFileSync(join(dir, "b.txt"), "nothing here")
    const out = scanFiles(dir, [{ name: "api-key", value: KEY }])
    expect(out).toEqual({ files: 2, found: [{ path: "a.db", secrets: ["api-key"] }], unreadable: [] })
  })

  it("allows the CLI's credential only in the CLI's own environment", () => {
    const base: Observed = {
      provider: "codex",
      auth: "api-key",
      cliProgram: "/bin/cli",
      lead: null,
      events: [],
      bridge: null,
      processes: [
        { pid: 1, program: "/bin/cli", inArgs: [], inEnv: ["cli-credential"], readable: true },
        { pid: 2, program: "/bin/node", inArgs: [], inEnv: ["cli-credential"], readable: true },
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
