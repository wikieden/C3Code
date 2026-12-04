/** A run that ends without a report still leaves a record of why (r0/shared.ts). */
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { recordEnd } from "../r0/shared.ts"

const dirs: Array<string> = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("recordEnd", () => {
  it("saves the reason, readable only by this user, and never a value it was told to hide", () => {
    const dir = mkdtempSync(join(tmpdir(), "record-end-"))
    dirs.push(dir)
    const path = recordEnd(
      "t0-claude",
      "error",
      "failed with sk-typed-credential-123 in it",
      ["sk-typed-credential-123", null],
      join(dir, "runs"),
    )
    expect(path).not.toBeNull()
    expect(readdirSync(join(dir, "runs"))).toHaveLength(1)
    const text = readFileSync(path!, "utf8")
    expect(text).not.toContain("sk-typed-credential-123")
    expect(JSON.parse(text)).toMatchObject({
      run: "t0-claude",
      outcome: "error",
      reason: "failed with [REDACTED] in it",
    })
    expect(statSync(path!).mode & 0o777).toBe(0o600)
  })

  it("returns null instead of failing when it cannot save", () => {
    expect(recordEnd("t1-codex", "did-not-start", "no terminal", [], "/dev/null/runs")).toBeNull()
  })
})
