/**
 * `--check-only`'s Codex settings check (r0/codexProbe.ts), with the fake Codex app-server.
 * The fake refuses `approval_policy = "untrusted"` at startup and turns off the rules of a
 * folder it does not trust, as Codex 0.174.0 does. It is NOT Codex.
 */
import { chmodSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { probeCodexSettings } from "../r0/codexProbe.ts"

const fixtures = resolve(import.meta.dirname, "fixtures")

const dirs: Array<string> = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const probe = async (model: string) => {
  const dir = mkdtempSync(join(tmpdir(), "codex-probe-test-"))
  dirs.push(dir)
  const cli = join(dir, "codex")
  writeFileSync(cli, `#!/bin/sh\nexec "${process.execPath}" "${join(fixtures, "fake-codex.ts")}" "$@"\n`)
  chmodSync(cli, 0o755)
  const result = await probeCodexSettings({ cli, model, root: dir, limitMs: 15_000 })
  return { ...result, left: readdirSync(dir).filter((f) => f !== "codex") }
}

describe("Codex settings check (--check-only)", () => {
  it("passes when Codex accepts the worker's settings, asks for untrusted and loads the rules", async () => {
    const result = await probe("fake-ok")
    expect(result.ok).toBe(true)
    expect(result.lines.join("\n")).toContain('thread policy: "untrusted"')
    expect(result.lines.join("\n")).toContain("C3Code's rules: loaded")
    // Its temporary folders are gone.
    expect(result.left).toEqual([])
  }, 60_000)

  it("fails when Codex turns the rules off, though it says it loaded them", async () => {
    const result = await probe("fake-rules-untrusted")
    expect(result.ok).toBe(false)
    expect(result.lines.join("\n")).toContain("Codex turned off the folder's rules")
  }, 60_000)

  it("fails when Codex does not load the rules", async () => {
    const result = await probe("fake-rules-ignored")
    expect(result.ok).toBe(false)
    expect(result.lines.join("\n")).toContain("C3Code's rules: not loaded")
  }, 60_000)
})
