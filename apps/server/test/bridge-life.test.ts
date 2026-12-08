/**
 * M8 finding: the Claude and Codex bridges ended themselves after a fixed 10 minutes, so a
 * real team that ran longer lost its lead and workers ("interrupted"). Now only a caller that
 * passes --max-life-ms (the tests) gets a limit; the bridge otherwise ends when C3Code closes
 * its input.
 */
import { spawn } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { afterAll, describe, expect, it } from "vitest"
import { realBridges } from "./realBridges.ts"

const agents = resolve(import.meta.dirname, "../agents")
const dir = mkdtempSync(join(tmpdir(), "c3-bridge-life-"))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const run = (args: ReadonlyArray<string>, closeInput: boolean) =>
  new Promise<{ code: number | null; ms: number }>((done) => {
    const started = Date.now()
    const child = spawn(process.execPath, args, { stdio: ["pipe", "ignore", "ignore"] })
    const guard = setTimeout(() => child.kill("SIGKILL"), 15_000)
    child.on("exit", (code) => {
      clearTimeout(guard)
      done({ code, ms: Date.now() - started })
    })
    if (closeInput) setTimeout(() => child.stdin.end(), 500)
  })

describe("a bridge's life", () => {
  const bridges = realBridges(dir)
  for (const provider of ["claude", "codex"] as const) {
    const program = bridges[provider]()
    const limit = program.args.indexOf("--max-life-ms")

    it(`${provider}: the tests' limit is passed, and it ends the bridge`, async () => {
      expect(limit).toBeGreaterThan(0)
      const args = program.args.toSpliced(limit + 1, 1, "1500")
      const { code, ms } = await run(args, false)
      expect(code).toBe(9)
      expect(ms).toBeGreaterThanOrEqual(1_400)
    })

    it(`${provider}: without --max-life-ms nothing ends it on a timer; closing its input does`, async () => {
      const args = program.args.toSpliced(limit, 2)
      const { code } = await run(args, true)
      expect(code).not.toBe(9)
      // The only exit(9) timer in the bridge is the one behind --max-life-ms.
      const source = readFileSync(join(agents, `${provider}-bridge.ts`), "utf8")
      const timers = source.match(/setTimeout\(\(\) => void exit\(9\)/g) ?? []
      expect(timers).toHaveLength(1)
      const block = source.indexOf('if (args["max-life-ms"] !== undefined) {')
      expect(block).toBeGreaterThan(0)
      expect(source.indexOf("setTimeout(() => void exit(9), ms)", block) - block).toBeLessThan(300)
    })
  }
})
