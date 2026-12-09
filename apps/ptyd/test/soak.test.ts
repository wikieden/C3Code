/**
 * O1 resource budget (COMBINED-DESIGN 1.3, after Orca #51151): 10 fake agents printing
 * without pause, one client reading them all. After a warm-up that fills every output
 * buffer, ptyd's memory may not grow by more than 10%, and no more terminals run than the
 * cap. The plan's full run is one hour: C3_SOAK_MS=3600000 pnpm --filter @c3code/ptyd test
 * soak. By default it runs for 20 seconds, as part of every check.
 */
import { afterEach, describe, expect, it } from "vitest"
import { baseEnv, FAKE_AGENT, rss, type Started, startPtyd } from "./helpers.ts"

const RUN_MS = Number(process.env.C3_SOAK_MS ?? 20_000)
const WARM_MS = Math.min(5000, RUN_MS / 4)
const AGENTS = 10

let started: Started | undefined
afterEach(async () => {
  await started?.cleanup()
  started = undefined
})

const median = (values: ReadonlyArray<number>) => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)]!

const sample = async (pid: number, count = 5) => {
  const values: Array<number> = []
  for (let i = 0; i < count; i++) {
    values.push(rss(pid))
    await new Promise((done) => setTimeout(done, 200))
  }
  return median(values)
}

describe("ten busy agents", () => {
  it(
    "keep ptyd's memory flat and the terminal count capped",
    async () => {
      started = await startPtyd(["--buffer-chars", String(256 * 1024), "--max-terminals", String(AGENTS)])
      const { client, dir } = started
      const received = new Map<string, number>()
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

      await new Promise((done) => setTimeout(done, WARM_MS))
      const baseline = await sample(client.daemonPid)
      const before = [...received.values()].reduce((a, b) => a + b, 0)
      const stopAt = Date.now() + RUN_MS - WARM_MS
      let peak = baseline
      while (Date.now() < stopAt) {
        await new Promise((done) => setTimeout(done, Math.min(10_000, stopAt - Date.now() + 1)))
        peak = Math.max(peak, rss(client.daemonPid))
      }
      const end = await sample(client.daemonPid)
      const after = [...received.values()].reduce((a, b) => a + b, 0)
      // Every agent kept printing, and the client kept receiving.
      expect(received.size).toBe(AGENTS)
      expect(after - before).toBeGreaterThan(AGENTS * 50_000 * ((RUN_MS - WARM_MS) / 10_000))
      const list = await client.list()
      expect(list.filter((t) => t.state === "running")).toHaveLength(AGENTS)
      console.log(`ptyd memory: ${baseline} KB after warm-up, ${end} KB at the end, ${peak} KB at most`)
      expect(end).toBeLessThanOrEqual(baseline * 1.1)
      for (const t of list) await client.signal(t.terminalId, "SIGKILL")
    },
    RUN_MS + 60_000,
  )
})
