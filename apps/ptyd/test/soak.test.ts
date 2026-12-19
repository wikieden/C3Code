/**
 * O1 resource budget (COMBINED-DESIGN 1.3, after Orca #51151): 10 fake agents printing
 * without pause, one client reading them all. After a warm-up that fills every output
 * buffer, ptyd's memory may not grow by more than 10%, and no more terminals run than the
 * cap. The plan's full run is one hour: C3_SOAK_MS=3600000 pnpm --filter @c3code/ptyd exec
 * vitest run test/soak.test.ts. By default it measures for 20 seconds, as part of every check.
 *
 * Between two full collections V8 lets garbage gather: usually 8 MB, 20 MB when it skips an
 * early one. A reading at any moment is therefore up to 15% off, so both ends are read right
 * after a forced collection. Three things are checked:
 *   - live memory: finds a leak in JavaScript or Buffers;
 *   - all memory ptyd holds: finds a leak outside V8 too, from about 1 MB/s in the default run;
 *   - the size of V8's young generation, which PTYD_NODE_FLAGS keeps small. A forced collection
 *     hides its growth from the other two.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { baseEnv, FAKE_AGENT, heldMemory, type Started, startPtyd, until } from "./helpers.ts"

const RUN_MS = Number(process.env.C3_SOAK_MS ?? 20_000)
const AGENTS = 10
const BUFFER_CHARS = 256 * 1024
const WARM_LIMIT_MS = 60_000
const YOUNG_LIMIT = 4 * 1024 * 1024
const PROBE = join(import.meta.dirname, "fixtures", "memory-probe.mjs")

let started: Started | undefined
let probeDir: string | undefined
afterEach(async () => {
  vi.unstubAllEnvs()
  await started?.cleanup()
  started = undefined
  if (probeDir !== undefined) rmSync(probeDir, { recursive: true, force: true })
  probeDir = undefined
})

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms))
const median = (values: ReadonlyArray<number>) => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)]!
const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`

interface Reading {
  /** Bytes in use right after the collection. */
  readonly live: number
  readonly youngPeak: number
  /** Kilobytes ptyd holds right after the collection. */
  readonly held: number
}

/** Makes ptyd collect its garbage (fixtures/memory-probe.mjs) and reads what it still holds. */
const read = async (pid: number, reports: string): Promise<Reading> => {
  const lines = () => (existsSync(reports) ? readFileSync(reports, "utf8").split("\n").slice(0, -1) : [])
  const before = lines().length
  process.kill(pid, "SIGUSR2")
  await until(() => lines().length > before, 10_000, "ptyd's memory report")
  const held: Array<number> = []
  for (let i = 0; i < 5; i++) {
    held.push(heldMemory(pid))
    await sleep(200)
  }
  return { ...(JSON.parse(lines().at(-1)!) as Omit<Reading, "held">), held: median(held) }
}

describe("ten busy agents", () => {
  it(
    "keep ptyd's memory flat and the terminal count capped",
    async () => {
      probeDir = mkdtempSync(join(tmpdir(), "ptyd-probe-"))
      const reports = join(probeDir, "memory.jsonl")
      vi.stubEnv("C3_MEMORY_PROBE", reports)
      vi.stubEnv("NODE_OPTIONS", `${process.env.NODE_OPTIONS ?? ""} --import=${JSON.stringify(PROBE)}`.trim())
      started = await startPtyd(["--buffer-chars", String(BUFFER_CHARS), "--max-terminals", String(AGENTS)])
      vi.unstubAllEnvs()
      const { client, dir } = started
      const pid = client.daemonPid
      const received = new Map<string, number>()
      const total = () => [...received.values()].reduce((a, b) => a + b, 0)
      client.onOutput((id, _offset, data) => received.set(id, (received.get(id) ?? 0) + data.length))
      for (let i = 0; i < AGENTS; i++) {
        await client.open({
          terminalId: `agent-${i}`,
          file: process.execPath,
          args: [FAKE_AGENT],
          cwd: dir,
          env: baseEnv({ TICK_MS: "10", BURST: "1000" }),
          cols: 120,
          rows: 40,
        })
        await client.attach(`agent-${i}`)
      }
      await expect(
        client.open({
          terminalId: "one-more",
          file: "/bin/sh",
          args: [],
          cwd: dir,
          env: baseEnv(),
          cols: 80,
          rows: 24,
        }),
      ).rejects.toThrow(/too many terminals/)

      const full = () => received.size === AGENTS && [...received.values()].every((n) => n >= BUFFER_CHARS)
      await until(full, WARM_LIMIT_MS, "every output buffer to fill")
      const first = await read(pid, reports)
      const before = total()
      const stopAt = Date.now() + RUN_MS
      let peak = first.held
      while (Date.now() < stopAt) {
        await sleep(Math.min(5000, stopAt - Date.now() + 1))
        peak = Math.max(peak, heldMemory(pid))
      }
      const last = await read(pid, reports)
      const printed = total() - before
      // Every agent kept printing, and the client kept receiving.
      expect(printed).toBeGreaterThan(AGENTS * 50_000 * (RUN_MS / 10_000))
      const list = await client.list()
      expect(list.filter((t) => t.state === "running")).toHaveLength(AGENTS)
      console.log(
        `ptyd memory after collection: held ${mb(first.held * 1024)}, then ${mb(last.held * 1024)}; ` +
          `live ${mb(first.live)}, then ${mb(last.live)}; at most ${mb(peak * 1024)} held in between; ` +
          `young generation ${mb(last.youngPeak)} at most`,
      )
      expect.soft(last.live, "live memory").toBeLessThanOrEqual(first.live * 1.1)
      expect.soft(last.held, "memory held").toBeLessThanOrEqual(first.held * 1.1)
      expect.soft(last.youngPeak, "young generation (PTYD_NODE_FLAGS)").toBeLessThanOrEqual(YOUNG_LIMIT)
      for (const t of list) await client.signal(t.terminalId, "SIGKILL")
    },
    WARM_LIMIT_MS + RUN_MS + 60_000,
  )
})
