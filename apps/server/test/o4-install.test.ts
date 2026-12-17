/**
 * O4: putting C3Code's hook into the user's Claude Code and Codex settings and taking it out
 * again (src/infra/hooks/install.ts, `pnpm c3code hooks`). Always temporary settings folders:
 * the real ones are never named here.
 */
import { spawnSync } from "node:child_process"
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { atLeast } from "../src/hooksCli.ts"
import {
  applyInstall,
  applyUninstall,
  type HookPlan,
  hookSetup,
  installChanges,
  uninstallChanges,
} from "../src/infra/hooks/install.ts"
import { isHookCommand } from "../src/infra/hooks/script.ts"
import { CLAUDE_HOOKS } from "../src/runtime/providers/claude.ts"
import { CODEX_HOOKS, codexHookHash } from "../src/runtime/providers/codex.ts"

const dirs: Array<string> = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const setup = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "o4-install-")))
  dirs.push(dir)
  const env = { HOME: dir, CLAUDE_CONFIG_DIR: join(dir, "claude"), CODEX_HOME: join(dir, "codex") }
  mkdirSync(env.CLAUDE_CONFIG_DIR)
  mkdirSync(env.CODEX_HOME)
  const home = join(dir, "c3code")
  return {
    dir,
    env,
    home,
    claude: CLAUDE_HOOKS.plan(env),
    codex: CODEX_HOOKS.plan(env),
    settings: join(env.CLAUDE_CONFIG_DIR, "settings.json"),
    hooksJson: join(env.CODEX_HOME, "hooks.json"),
    toml: join(env.CODEX_HOME, "config.toml"),
  }
}
const read = (path: string) => readFileSync(path, "utf8")
const install = (plan: HookPlan, home: string) => applyInstall(installChanges(plan, home), home)
const uninstall = (plan: HookPlan, home: string) => applyUninstall([plan], uninstallChanges(plan, home), home)

/** Settings as a user may have written them: their own hooks, spacing and no final line end. */
const CLAUDE_USER = `{
    "model": "opus",
    "hooks": {
        "Stop": [ { "hooks": [ { "type": "command", "command": "say done" } ] } ],
        "PreCompact": []
    },
    "env": { "A": "1" }
}`
const CODEX_USER = `{"description":"mine","hooks":{"Stop":[{"hooks":[{"type":"command","command":"echo mine"}]}]}}\n`
const tomlUser = (hooksJson: string) => `# my settings
model = "m"
note = """
[hooks.state."not a table"]
"""

[hooks.state."${hooksJson}:stop:0:0"]
trusted_hash = "${codexHookHash("Stop", { command: "echo mine", timeout: 600 })}"

[features]
web = true
`

describe("O4: installing keeps what the user has", () => {
  it("Claude: our hooks come after the user's, and uninstalling restores every byte", () => {
    const t = setup()
    writeFileSync(t.settings, CLAUDE_USER, { mode: 0o640 })
    chmodSync(t.settings, 0o640)
    expect(hookSetup(t.claude, t.home)).toBe("not-installed")
    install(t.claude, t.home)
    expect(hookSetup(t.claude, t.home)).toBe("installed")
    const now = JSON.parse(read(t.settings))
    expect(Object.keys(now)).toEqual(["model", "hooks", "env"])
    expect(now).toMatchObject({ model: "opus", env: { A: "1" } })
    expect(now.hooks.Stop[0]).toEqual({ hooks: [{ type: "command", command: "say done" }] })
    expect(now.hooks.PreCompact).toEqual([])
    expect(isHookCommand(now.hooks.Stop[1].hooks[0].command)).toBe(true)
    for (const event of t.claude.events) expect(now.hooks[event.name], event.name).toBeDefined()
    expect(statSync(t.settings).mode & 0o777).toBe(0o640)
    expect(read(`${t.settings}.pre-c3code`)).toBe(CLAUDE_USER)
    // Installing again changes nothing.
    expect(installChanges(t.claude, t.home)).toEqual([])

    expect(uninstall(t.claude, t.home)).toEqual([])
    expect(read(t.settings)).toBe(CLAUDE_USER)
    expect(readdirSync(t.env.CLAUDE_CONFIG_DIR)).toEqual(["settings.json"])
    expect(hookSetup(t.claude, t.home)).toBe("not-installed")
    expect(existsSync(join(t.home, "agent-hooks", "hook.sh"))).toBe(false)
  })

  it("Codex: the user's hook keeps its place and its approval; ours are approved", () => {
    const t = setup()
    writeFileSync(t.hooksJson, CODEX_USER)
    writeFileSync(t.toml, tomlUser(t.hooksJson))
    install(t.codex, t.home)
    expect(hookSetup(t.codex, t.home)).toBe("installed")
    expect(JSON.parse(read(t.hooksJson)).hooks.Stop[0].hooks[0].command).toBe("echo mine")
    expect(read(t.toml).startsWith(tomlUser(t.hooksJson))).toBe(true)
    expect(read(t.toml)).toContain(`[hooks.state."${t.hooksJson}:stop:1:0"]`)
    expect(read(t.toml)).toContain(`[hooks.state."${t.hooksJson}:session_start:0:0"]`)
    uninstall(t.codex, t.home)
    expect(read(t.hooksJson)).toBe(CODEX_USER)
    expect(read(t.toml)).toBe(tomlUser(t.hooksJson))
    expect(readdirSync(t.env.CODEX_HOME).toSorted()).toEqual(["config.toml", "hooks.json"])
  })

  it("files C3Code made are gone after uninstalling", () => {
    const t = setup()
    for (const plan of [t.claude, t.codex]) {
      install(plan, t.home)
      expect(hookSetup(plan, t.home)).toBe("installed")
      uninstall(plan, t.home)
    }
    expect(readdirSync(t.env.CLAUDE_CONFIG_DIR)).toEqual([])
    expect(readdirSync(t.env.CODEX_HOME)).toEqual([])
  })

  it("settings changed after installing: only our entries go, and the copy stays", () => {
    const t = setup()
    writeFileSync(t.settings, CLAUDE_USER)
    writeFileSync(t.hooksJson, CODEX_USER)
    writeFileSync(t.toml, tomlUser(t.hooksJson))
    install(t.claude, t.home)
    install(t.codex, t.home)
    const settings = JSON.parse(read(t.settings))
    settings.theme = "dark"
    settings.hooks.Stop.push({ hooks: [{ type: "command", command: "later" }] })
    writeFileSync(t.settings, JSON.stringify(settings))
    writeFileSync(t.toml, `${read(t.toml)}\n[projects."/x"]\ntrust_level = "trusted"\n`)
    // A hook the user added after ours is named by its place in Codex's approvals.
    const hooks = JSON.parse(read(t.hooksJson))
    hooks.hooks.Stop.push({ hooks: [{ type: "command", command: "theirs" }] })
    writeFileSync(t.hooksJson, JSON.stringify(hooks))

    expect(uninstall(t.claude, t.home)).toEqual([`${t.settings}.pre-c3code`])
    expect(JSON.parse(read(t.settings))).toEqual({
      ...JSON.parse(CLAUDE_USER),
      theme: "dark",
      hooks: {
        Stop: [
          { hooks: [{ type: "command", command: "say done" }] },
          { hooks: [{ type: "command", command: "later" }] },
        ],
        PreCompact: [],
      },
    })
    uninstall(t.codex, t.home)
    expect(JSON.parse(read(t.hooksJson)).hooks).toEqual({
      Stop: [
        { hooks: [{ type: "command", command: "echo mine" }] },
        { hooks: [] },
        { hooks: [{ type: "command", command: "theirs" }] },
      ],
    })
    expect(read(t.toml)).toBe(`${tomlUser(t.hooksJson)}\n[projects."/x"]\ntrust_level = "trusted"\n`)
  })

  it("writes through a symlink and leaves it one", () => {
    const t = setup()
    const real = join(t.dir, "dotfiles.json")
    writeFileSync(real, CLAUDE_USER)
    symlinkSync(real, t.settings)
    install(t.claude, t.home)
    expect(lstatSync(t.settings).isSymbolicLink()).toBe(true)
    expect(read(real)).toContain("agent-hooks/hook.sh")
    uninstall(t.claude, t.home)
    expect(lstatSync(t.settings).isSymbolicLink()).toBe(true)
    expect(read(real)).toBe(CLAUDE_USER)
  })
})

describe("O4: what it does not understand, it does not change", () => {
  it("refuses settings that are not as expected", () => {
    const t = setup()
    const claude = (text: string) => {
      writeFileSync(t.settings, text)
      expect(hookSetup(t.claude, t.home), text).toBe("unreadable")
      expect(() => installChanges(t.claude, t.home), text).toThrow(t.settings)
    }
    claude(`{ "model": "x", // a comment\n }`)
    claude("[]")
    claude(`{"hooks": []}`)
    claude(`{"hooks": {"Stop": {"hooks": []}}}`)
    claude(`{"hooks": {"Stop": [{"command": "x"}]}}`)
    writeFileSync(t.hooksJson, `{"version": 2, "hooks": {}}`)
    expect(() => installChanges(t.codex, t.home)).toThrow("version")
    rmSync(t.hooksJson)
    for (const toml of [`hooks = { state = {} }\n`, `hooks.state."x".trusted_hash = "y"\n`, `[hooks]\nstate = {}\n`]) {
      writeFileSync(t.toml, toml)
      expect(() => installChanges(t.codex, t.home), toml).toThrow("a form C3Code does not change")
    }
  })

  it("does not write over a change made while the user was answering", () => {
    const t = setup()
    writeFileSync(t.settings, CLAUDE_USER)
    const changes = installChanges(t.claude, t.home)
    writeFileSync(t.settings, `{"mine": true}`)
    expect(() => applyInstall(changes, t.home)).toThrow("changed meanwhile")
    expect(read(t.settings)).toBe(`{"mine": true}`)
  })

  it("says when hooks are off, or no longer as installed", () => {
    const t = setup()
    install(t.claude, t.home)
    const settings = JSON.parse(read(t.settings))
    writeFileSync(t.settings, JSON.stringify({ ...settings, disableAllHooks: true }))
    expect(hookSetup(t.claude, t.home)).toBe("disabled")
    const { Stop: _, ...rest } = settings.hooks
    writeFileSync(t.settings, JSON.stringify({ hooks: rest }))
    expect(hookSetup(t.claude, t.home)).toBe("changed")
    install(t.claude, t.home)
    expect(hookSetup(t.claude, t.home)).toBe("installed")
    writeFileSync(join(t.home, "agent-hooks", "hook.sh"), "#!/bin/sh\n")
    expect(hookSetup(t.claude, t.home)).toBe("changed")

    install(t.codex, t.home)
    const toml = read(t.toml)
    writeFileSync(t.toml, `${toml}\n[features]\nhooks = false\n`)
    expect(hookSetup(t.codex, t.home)).toBe("disabled")
    writeFileSync(t.toml, toml.replace(/sha256:[0-9a-f]{4}/, "sha256:0000"))
    expect(hookSetup(t.codex, t.home)).toBe("changed")
  })
})

describe("O4: Codex's approvals", () => {
  it("uses the hash Codex computes (checked against codex-cli 0.174.0)", () => {
    // Codex listed a hook with this approval as trusted.
    const canonical = `{"event_name":"pre_tool_use","hooks":[{"async":false,"command":"x","timeout":5,"type":"command"}]}`
    const ran = spawnSync("/usr/bin/shasum", ["-a", "256"], { input: canonical, encoding: "utf8" })
    expect(codexHookHash("PreToolUse", { command: "x", timeout: 5 })).toBe(`sha256:${ran.stdout.split(" ")[0]}`)
  })
})

const withClis = (claude = "2.1.337 (Claude Code)", codex = "codex-cli 0.174.0") => {
  const t = setup()
  mkdirSync(join(t.dir, "bin"))
  for (const [name, version] of Object.entries({ claude, codex }))
    writeFileSync(join(t.dir, "bin", name), `#!/bin/sh\necho "${version}"\n`, { mode: 0o755 })
  // The CLIs' own login files, where each keeps them.
  for (const path of [
    join(t.dir, ".claude.json"),
    join(t.env.CLAUDE_CONFIG_DIR, ".claude.json"),
    join(t.env.CLAUDE_CONFIG_DIR, ".credentials.json"),
    join(t.env.CODEX_HOME, "auth.json"),
  ])
    writeFileSync(path, "{}")
  return t
}

describe("O4: pnpm c3code hooks", () => {
  const CLI = resolve(import.meta.dirname, "../src/cli.ts")
  const FS_LOG = resolve(import.meta.dirname, "fixtures/fs-log.mjs")

  const run = (t: ReturnType<typeof setup>, ...args: ReadonlyArray<string>) => {
    const fsLog = join(t.dir, "fs.log")
    const ran = spawnSync(process.execPath, ["--import", FS_LOG, CLI, "hooks", ...args, "--dir", t.home], {
      env: { ...t.env, PATH: `${join(t.dir, "bin")}:/usr/bin:/bin`, SHELL: "/bin/sh", C3_TEST_FS_LOG: fsLog },
      encoding: "utf8",
    })
    const opened = existsSync(fsLog)
      ? read(fsLog)
          .split("\n")
          .filter((p) => p.startsWith(t.dir))
      : []
    return { status: ran.status, out: ran.stdout + ran.stderr, opened }
  }
  it("says what changes and changes nothing without a yes; then installs, and uninstalls", () => {
    const t = withClis()
    writeFileSync(t.settings, CLAUDE_USER)
    const asked = run(t, "install")
    expect(asked.status).toBe(1)
    for (const path of [t.settings, t.hooksJson, t.toml, join(t.home, "agent-hooks", "hook.sh")])
      expect(asked.out).toContain(path)
    expect(asked.out).toContain("Nothing was changed")
    expect(read(t.settings)).toBe(CLAUDE_USER)
    expect(existsSync(t.hooksJson) || existsSync(t.home)).toBe(false)

    const installed = run(t, "install", "--yes")
    expect([installed.status, installed.out]).toEqual([0, expect.stringContaining("Codex: installed")])
    expect(run(t, "status").out).toMatch(/Claude Code: installed .*\nCodex: installed /)
    expect(run(t, "install", "--yes").out).toContain("Nothing to install")
    const removed = run(t, "uninstall", "--yes")
    expect(removed.status).toBe(0)
    expect(read(t.settings)).toBe(CLAUDE_USER)
    expect(existsSync(t.hooksJson) || existsSync(t.toml)).toBe(false)

    // ARCHITECTURE-PLAN 2.1: only the files it names are opened, never a login file.
    const { opened } = removed
    expect(opened).toContain(t.settings)
    expect(opened.filter((p) => /auth|credential|\.claude\.json/.test(p))).toEqual([])
    const named = [t.settings, t.hooksJson, t.toml]
    expect(opened.filter((p) => !p.startsWith(t.home) && !named.some((n) => p.startsWith(n)))).toEqual([])
  })

  it("installs one CLI alone, and skips one that is too old or missing", () => {
    const t = withClis("2.1.300 (Claude Code)")
    const both = run(t, "install", "--yes")
    expect(both.out).toContain("Claude Code: 2.1.300 (Claude Code) is too old")
    expect(existsSync(t.settings)).toBe(false)
    expect(hookSetup(t.codex, t.home)).toBe("installed")
    expect(run(t, "uninstall", "codex", "--yes").status).toBe(0)
    rmSync(join(t.dir, "bin", "codex"))
    expect(run(t, "install", "codex", "--yes").out).toContain("Codex: not found, skipped.")
    expect(run(t, "install", "other").status).toBe(1)
    expect([atLeast("2.1.335", "2.1.335"), atLeast("2.2.0", "2.1.335"), atLeast("2.1.99", "2.1.335")]).toEqual([
      true,
      true,
      false,
    ])
  })
})
