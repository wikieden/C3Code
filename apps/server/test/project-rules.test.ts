/** v0.1.2: which of the project's instructions Claude Code in chat gets (agents/projectRules.ts). */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { importsIn, MAX_RULES, projectRules } from "../agents/projectRules.ts"

let base = ""
let root = ""
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "c3-rules-"))
  root = join(base, "project")
  mkdirSync(root)
})
afterEach(() => rmSync(base, { recursive: true, force: true }))

const put = (path: string, text: string) => {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), text)
}

describe("the project's instructions", () => {
  it("are nothing when the project has none", () => {
    put("README.md", "hello")
    expect(projectRules(root)).toEqual({ files: [], outside: [], text: null })
  })

  it("are CLAUDE.md and the rules; AGENTS.md only when there is no CLAUDE.md, as in Claude Code", () => {
    put("AGENTS.md", "agents rule")
    expect(projectRules(root).files).toEqual(["AGENTS.md"])
    put(".claude/rules/web/style.md", "style rule")
    put("CLAUDE.md", "claude rule")
    const { files, text } = projectRules(root)
    expect(files).toEqual(["CLAUDE.md", ".claude/rules/web/style.md"])
    expect(text).toContain("Contents of CLAUDE.md:\n\nclaude rule")
    expect(text).toContain("style rule")
    expect(text).not.toContain("agents rule")
  })

  it("include imported files once each, relative to the file they are in, four deep", () => {
    put("CLAUDE.md", "See @AGENTS.md and @docs/one.md")
    put("AGENTS.md", "agents rule, back to @CLAUDE.md")
    for (const [name, next] of [
      ["one", "two"],
      ["two", "three"],
      ["three", "four"],
      ["four", "five"],
    ])
      put(`docs/${name}.md`, `@${next}.md`)
    put("docs/five.md", "too deep")
    expect(projectRules(root).files).toEqual([
      "CLAUDE.md",
      "AGENTS.md",
      "docs/one.md",
      "docs/two.md",
      "docs/three.md",
      "docs/four.md",
    ])
  })

  it("never come from outside the folder", () => {
    writeFileSync(join(base, "secret.md"), "private text")
    put("CLAUDE.md", "@../secret.md @linked.md @~/x.md")
    symlinkSync(join(base, "secret.md"), join(root, "linked.md"))
    const { files, outside, text } = projectRules(root)
    expect(files).toEqual(["CLAUDE.md"])
    expect(outside).toEqual(["../secret.md", "linked.md"])
    expect(text).not.toContain("private text")
  })

  it("read a CLAUDE.md that links to AGENTS.md once", () => {
    put("AGENTS.md", "shared rule")
    symlinkSync("AGENTS.md", join(root, "CLAUDE.md"))
    expect(projectRules(root).files).toEqual(["CLAUDE.md"])
  })

  it("are cut when they are very long, and say so", () => {
    put("CLAUDE.md", "x".repeat(MAX_RULES + 10))
    const { text } = projectRules(root)
    expect(text!.length).toBeLessThan(MAX_RULES + 2_000)
    expect(text).toContain("Read the rest from CLAUDE.md")
  })

  it("take no import from code", () => {
    expect(importsIn("@a.md\n`@b.md`\n```\n@c.md\n```\nmail me@d.md, @with\\ space.md")).toEqual([
      "a.md",
      "with space.md",
    ])
  })
})
