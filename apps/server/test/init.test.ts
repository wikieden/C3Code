/**
 * M8: `pnpm c3code init` (src/init.ts, src/cli.ts). Fake CLIs that only print a version; no
 * model runs. The written config must start the real server.
 */
import { execFileSync, spawn, spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { buildConfig, type InitInput } from "../src/init.ts"
import { nodeSupported, TESTED_CLIS } from "../src/runtime/providers/tested.ts"

const CLI = resolve(import.meta.dirname, "../src/cli.ts")
const MAIN = resolve(import.meta.dirname, "../src/main.ts")
const dirs: Array<string> = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const input = (over: Partial<InitInput> = {}): InitInput => ({
  dir: "/c3",
  repo: "/repo",
  port: 5420,
  home: "/home/u",
  codexHome: "/home/u/.codex",
  claude: { path: "/bin/claude", version: TESTED_CLIS.claude, model: "claude-model" },
  claudeAuth: "subscription",
  codex: { path: "/bin/codex", version: TESTED_CLIS.codex, model: "codex-model" },
  dsh: null,
  tested: TESTED_CLIS,
  ...over,
})

describe("init: the config", () => {
  it("uses each CLI found, with the user's own login, and notes an untested version", () => {
    const result = buildConfig(input({ codex: { path: "/bin/codex", version: "codex-cli 9.9.9", model: "m" } }))
    expect(result.problems).toEqual([])
    const config = result.config as { providers: Record<string, { args: Array<string> }> } & Record<string, unknown>
    expect(Object.keys(config.providers)).toEqual(["claude", "codex"])
    expect(config).toMatchObject({ port: 5420, dataDir: "/c3/data", workRoot: "/c3/agents", repo: "/repo" })
    const claude = config.providers.claude!.args
    expect(claude).toEqual(expect.arrayContaining(["--cli", "/bin/claude", "--model", "claude-model"]))
    expect(claude.join(" ")).toContain("--auth subscription --home-mode shared --user-home /home/u")
    expect(config.providers.codex!.args.join(" ")).toContain("--codex-home /home/u/.codex")
    expect(result.notes.join("\n")).toContain("not the tested codex-cli 0.174.0; it is still used")
    expect(result.notes.join("\n")).toContain("dsh: not found")
  })

  it("signs Claude in with the API key from the server's shell, given to Claude alone (M8 §6)", () => {
    const result = buildConfig(input({ claudeAuth: "api-key" }))
    const config = result.config as { providers: Record<string, { args: Array<string> }> } & Record<string, unknown>
    const claude = config.providers.claude!.args.join(" ")
    expect(claude).toContain("--auth api-key")
    expect(claude).not.toContain("--home-mode shared")
    expect(claude).not.toContain("--user-home")
    expect(config.secretEnv).toEqual({ claude: "ANTHROPIC_API_KEY" })
    // Codex keeps the user's own login.
    expect(config.providers.codex!.args.join(" ")).toContain("--auth subscription --home-mode shared")
    expect(result.notes.join("\n")).toContain("signs in with your API key, ANTHROPIC_API_KEY")
    // No Claude, no key to read.
    const codexOnly = buildConfig(input({ claudeAuth: "api-key", claude: { path: null, version: null, model: null } }))
    expect(codexOnly.config).not.toHaveProperty("secretEnv")
    // A subscription needs no key.
    expect(buildConfig(input()).config).not.toHaveProperty("secretEnv")
  })

  it("needs a model for each CLI it found, and a lead", () => {
    expect(buildConfig(input({ claude: { path: "/bin/claude", version: "x", model: null } })).problems).toEqual([
      "Claude Code was found: give its model with --claude-model <id>.",
    ])
    const none = buildConfig(
      input({
        claude: { path: null, version: null, model: null },
        codex: { path: "/bin/codex", version: null, model: "m" },
      }),
    )
    expect(none.config).toBeNull()
    expect(none.problems.join("\n")).toContain("needs Claude Code or Codex as its lead")
  })

  it("adds dsh only when its safeguards are in place", () => {
    const left = buildConfig(input({ dsh: { problem: "dsh 0.3.0 is not the tested version" } }))
    expect(Object.keys((left.config as { providers: object }).providers)).toEqual(["claude", "codex"])
    expect(left.notes.join("\n")).toContain("dsh: left out: dsh 0.3.0 is not the tested version")
    const dsh = { program: { command: "node", args: ["acp-bridge.ts"] }, env: { DEEPSEEK_API_KEY: null } }
    const used = buildConfig(input({ dsh })).config as Record<string, Record<string, unknown>>
    expect(used.providers!.dsh).toEqual(dsh.program)
    expect(used.providerEnv).toEqual({ dsh: dsh.env })
  })

  it("knows the lowest supported Node", () => {
    expect(nodeSupported("v24.22.3")).toBe(true)
    expect(nodeSupported("v26.13.1")).toBe(true)
    expect(nodeSupported("v24.14.1")).toBe(false)
    expect(nodeSupported("v22.20.0")).toBe(false)
  })
})

describe("pnpm c3code init", () => {
  it("finds the CLIs, writes a config only this user can read, and the server starts with it", async () => {
    const root = mkdtempSync(join(tmpdir(), "c3-init-"))
    dirs.push(root)
    const home = join(root, "home")
    const bin = join(root, "bin")
    mkdirSync(home)
    mkdirSync(bin)
    const fake = (name: string, version: string) => {
      const path = join(bin, name)
      writeFileSync(path, `#!/bin/sh\necho "${version}"\n`, { mode: 0o755 })
      return path
    }
    fake("claude", TESTED_CLIS.claude)
    fake("codex", "codex-cli 0.175.0")
    const repo = join(root, "repo")
    mkdirSync(repo)
    execFileSync("git", ["init", "-q", repo])
    const dir = join(root, "c3")
    const port = 20_000 + Math.floor(Math.random() * 20_000)
    const env = { HOME: home, SHELL: "/bin/sh", PATH: `${bin}:/usr/bin:/bin` }
    const args = [CLI, "init", "--repo", repo, "--dir", dir, "--port", String(port)]
    const run = (extra: Array<string>) => spawnSync(process.execPath, [...args, ...extra], { env, encoding: "utf8" })

    const noModel = run([])
    expect(noModel.status).toBe(1)
    expect(noModel.stderr).toContain("give its model with --claude-model")

    const ok = run(["--claude-model", "claude-model", "--codex-model", "codex-model"])
    expect(ok.stderr).toBe("")
    expect(ok.status).toBe(0)
    expect(ok.stdout).toContain("not the tested codex-cli 0.174.0")
    expect(ok.stdout).toContain(`Wrote ${join(dir, "config.json")}`)
    const configPath = join(dir, "config.json")
    expect(statSync(configPath).mode & 0o777).toBe(0o600)
    const config = JSON.parse(readFileSync(configPath, "utf8"))
    expect(config.providers.claude.args).toEqual(expect.arrayContaining(["--cli", join(bin, "claude")]))
    expect(config.repo).toBe(repo)
    expect(Object.keys(config.providers)).toEqual(["claude", "codex"])
    // The default: Claude signs in with ANTHROPIC_API_KEY, which this shell does not set.
    expect(config.providers.claude.args).toEqual(expect.arrayContaining(["--auth", "api-key"]))
    expect(config.secretEnv).toEqual({ claude: "ANTHROPIC_API_KEY" })
    expect(ok.stdout).toContain("ANTHROPIC_API_KEY is not set in your login shell")
    expect(run(["--claude-auth", "key", "--force"]).stderr).toContain("--claude-auth must be api-key or subscription")

    // Not replaced without --force.
    const again = run(["--claude-model", "claude-model", "--codex-model", "codex-model"])
    expect(again.status).toBe(1)
    expect(again.stderr).toContain("already exists")

    const server = spawn(process.execPath, [MAIN, configPath], { env: { ...env, PATH: process.env.PATH ?? "" } })
    let output = ""
    server.stdout.on("data", (c: Buffer) => (output += c.toString()))
    server.stderr.on("data", (c: Buffer) => (output += c.toString()))
    try {
      const deadline = Date.now() + 20_000
      while (!output.includes("Listening on")) {
        if (server.exitCode !== null || Date.now() > deadline) throw new Error(`the server did not start:\n${output}`)
        await new Promise((done) => setTimeout(done, 50))
      }
      expect((await fetch(`http://127.0.0.1:${port}/auth/launch`)).ok).toBe(true)
    } finally {
      server.kill()
    }
  }, 60_000)
})
