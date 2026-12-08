/**
 * M8: the real-run runner (real/m8.ts) end to end with fake CLIs behind the real bridges, for
 * the three pairings. The fakes act out the scenario (fixtures/fake-role.ts "fake-m8", fake
 * dsh "m8"), so every check the runner makes must pass; a real run differs only in the CLIs.
 * No model runs.
 */
import { execFileSync } from "node:child_process"
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { BRANCH, runM8 } from "../real/m8.ts"
import { PAIRINGS, type Pairing } from "../real/m8Scenario.ts"
import { fakeDsh } from "./fakeDsh.ts"
import { LOGIN, realBridges } from "./realBridges.ts"
import { M8_CONFIG } from "./fixtures/fake-role.ts"

/** Not real keys. */
const FAKE_DSH_KEY = "sk-fake-dsh-key-for-m8-runner-test"
const FAKE_CLAUDE_KEY = "sk-ant-fake-claude-key-for-m8-runner-test"

const dirs: Array<string> = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("M8 runner with fake CLIs", () => {
  it.each(Object.keys(PAIRINGS) as Array<Pairing>)(
    "%s: every check passes",
    async (pairing) => {
      const dir = mkdtempSync(join(tmpdir(), "m8-runner-"))
      dirs.push(dir)
      const bridges = realBridges(dir)
      const lines: Array<string> = []
      const result = await runM8({
        roles: PAIRINGS[pairing],
        runDir: join(dir, "run"),
        providers: {
          claude: bridges.claude("fake-m8"),
          codex: bridges.codex("fake-m8"),
          dsh: fakeDsh(join(dir, "dsh-install"), { mode: "m8", log: join(dir, "acp.jsonl") }),
        },
        // M8 run 6: the server must hand this to dsh; the fake dsh refuses every turn without it.
        serverEnv: { PATH: process.env.PATH ?? "", DEEPSEEK_API_KEY: FAKE_DSH_KEY },
        secrets: [
          { name: "fake Codex login", value: LOGIN },
          { name: "DEEPSEEK_API_KEY", value: FAKE_DSH_KEY },
        ],
        watched: [dir],
        ignoreNew: /^(run|acp\.jsonl|bridge-.*\.json|homes|bin|codex-home|home|dsh-install)$/,
        reportPattern: join(dir, "bridge-{launch}.json"),
        timeoutMs: 120_000,
        pollMs: 100,
        say: (line) => lines.push(line),
      })
      const failed = result.checks.filter((c) => !c.ok)
      expect(failed, `${JSON.stringify(failed, null, 1)}\n${lines.join("\n")}`).toEqual([])
      expect(result.checks.map((c) => c.id)).toEqual(
        expect.arrayContaining(["conflict", "outside-scope", "question-to-user", "command-refused", "saved"]),
      )
      const record = JSON.parse(readFileSync(result.recordPath, "utf8"))
      // The saved branch holds the lead's resolution of the shared line, and not the outside file.
      expect(record.repo.branchCommit).toBe(record.team.git.save.commit)
      const show = (path: string) =>
        execFileSync("git", ["show", `${BRANCH}:${path}`], {
          cwd: join(dir, "run", "repo"),
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
        })
      expect(show("src/config.js")).toBe(M8_CONFIG.merged)
      expect(() => show("CHANGES.md")).toThrow()
      expect(record.answers.map((a: { answer: string }) => a.answer).join("\n")).toContain("Use 5.")
      if (PAIRINGS[pairing].worker === "codex" || PAIRINGS[pairing].reviewer === "codex")
        expect(record.codexStartup.length).toBeGreaterThan(0)
      expect(readFileSync(result.rawPath, "utf8").length).toBeGreaterThan(0)
      if (Object.values(PAIRINGS[pairing]).includes("dsh")) {
        const keys = readFileSync(join(dir, "acp.jsonl"), "utf8")
          .split("\n")
          .filter((line) => line.includes('"deepseek-key"'))
        expect(keys.length).toBeGreaterThan(0)
        expect(keys.every((line) => line.includes("true"))).toBe(true)
      }
    },
    240_000,
  )

  it("claude-codex with Claude on an API key (M8 §6): every check passes, the key reaches Claude alone", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m8-runner-"))
    dirs.push(dir)
    const bridges = realBridges(dir)
    const lines: Array<string> = []
    const result = await runM8({
      roles: PAIRINGS["claude-codex"],
      runDir: join(dir, "run"),
      providers: { claude: bridges.claude("fake-m8", "api-key"), codex: bridges.codex("fake-m8") },
      secretEnv: { claude: "ANTHROPIC_API_KEY" },
      serverEnv: { PATH: process.env.PATH ?? "", ANTHROPIC_API_KEY: FAKE_CLAUDE_KEY },
      secrets: [
        { name: "fake Codex login", value: LOGIN },
        { name: "ANTHROPIC_API_KEY", value: FAKE_CLAUDE_KEY },
      ],
      watched: [dir],
      ignoreNew: /^(run|bridge-.*\.json|homes|bin|codex-home|home)$/,
      reportPattern: join(dir, "bridge-{launch}.json"),
      timeoutMs: 120_000,
      pollMs: 100,
      say: (line) => lines.push(line),
    })
    const failed = result.checks.filter((c) => !c.ok)
    expect(failed, `${JSON.stringify(failed, null, 1)}\n${lines.join("\n")}`).toEqual([])
    const reports = readdirSync(dir)
      .filter((name) => /^bridge-.*\.json$/.test(name))
      .map((name) => readFileSync(join(dir, name), "utf8"))
    const claude = reports.filter((text) => text.includes('"apiKeySource"'))
    expect(claude.length).toBeGreaterThan(0)
    // Claude Code saw the key as ANTHROPIC_API_KEY, in a home of its own.
    expect(claude.every((text) => text.includes('"apiKeySource": "ANTHROPIC_API_KEY"'))).toBe(true)
    // No bridge wrote the key down.
    expect(reports.some((text) => text.includes(FAKE_CLAUDE_KEY))).toBe(false)
  }, 240_000)
})
