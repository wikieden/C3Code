/**
 * O4: `pnpm c3code hooks` (src/hooks.ts), run as the user runs it, with fake CLIs that only print a
 * version. Always temporary settings folders: the real ones are never named here. What the
 * installer writes is tested in apps/server/test/o4-install.test.ts.
 */
import { CLAUDE_HOOKS, CODEX_HOOKS, hookSetup } from "@c3code/server/setup"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { atLeast } from "../src/hooks.ts"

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

/** Settings as a user may have written them: their own hooks, spacing and no final line end. */
const CLAUDE_USER = `{
    "model": "opus",
    "hooks": {
        "Stop": [ { "hooks": [ { "type": "command", "command": "say done" } ] } ],
        "PreCompact": []
    },
    "env": { "A": "1" }
}`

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
  const CLI = resolve(import.meta.dirname, "../src/main.ts")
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
