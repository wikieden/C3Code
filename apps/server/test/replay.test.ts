/**
 * M5 pass criterion 1, the replay half: the same one-task scenario for the three pairings,
 * with every agent played from a replay (src/replay/player.ts) instead of a bridge. The
 * replays are "rebuilt, not recorded" (test/replays/record.test.ts): no model ran to make them,
 * and none runs here.
 *
 * Claude and Codex agents are played in place of their bridge; the dsh worker is played in
 * place of the ACP agent, behind the real ACP bridge, so dsh's launch check still applies.
 * Each player stops at the first line C3Code sends that differs from the replay, and writes
 * what it found; the test reads those reports.
 */
import * as Effect from "effect/Effect"
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { fakeDsh } from "./fakeDsh.ts"
import { pause, World } from "./harness.ts"
import { makeT2Repo } from "./realBridges.ts"
import { LABEL } from "./replays/record.ts"
import { PAIRINGS, scenario } from "./replays/scenario.ts"

const PLAYER = resolve(import.meta.dirname, "../src/replay/player.ts")
const REPLAYS = resolve(import.meta.dirname, "replays")

let world: World | null = null
const dirs: Array<string> = []
afterEach(async () => {
  await world?.cleanup()
  world = null
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("criterion 1: plan to review over WebSocket RPC, replays", () => {
  it.each(PAIRINGS.map((p) => [p.name, p] as const))(
    "%s",
    async (name, pairing) => {
      const replays = join(REPLAYS, name)
      const files = readdirSync(replays).filter((f) => f.endsWith(".jsonl"))
      // Every file says what it is.
      for (const file of files) {
        const header = JSON.parse(readFileSync(join(replays, file), "utf8").split("\n")[0]!)
        expect(header).toMatchObject({ replay: 1, label: LABEL })
      }
      const dir = mkdtempSync(join(tmpdir(), "c3-replay-"))
      const repo = makeT2Repo(mkdtempSync(join(tmpdir(), "c3-replay-repo-")))
      dirs.push(dir, repo)
      const state = join(dir, "state")
      mkdirSync(state)
      const player = { command: process.execPath, args: [PLAYER, "--dir", replays, "--state", state] }
      const w = (world = new World({ plan: { tasks: [], reviewer: null } }))
      await w.start({
        access: "worker-tools",
        repo,
        readyTimeoutMs: 30_000,
        extraProviders: {
          claude: player,
          codex: player,
          dsh: fakeDsh(join(dir, "dsh-install"), {
            mode: "t2",
            log: join(dir, "acp.jsonl"),
            replay: { dir: replays, state },
          }),
        },
      })
      // A player that finds a difference stops at once; say what it was, not that the team timed out.
      const run = { playing: true }
      const differs = async () => {
        while (run.playing) {
          for (const f of readdirSync(state).filter((x) => x.endsWith(".report.json"))) {
            const r = JSON.parse(readFileSync(join(state, f), "utf8"))
            if (r.mismatch !== undefined) throw new Error(`replay ${f} differs: ${JSON.stringify(r)}`)
          }
          await pause(50)
        }
      }
      const team = await Promise.race([Effect.runPromise(scenario(w, pairing)), differs().then(() => null)]).finally(
        () => (run.playing = false),
      )
      if (team === null) throw new Error("unreachable")
      expect(Object.values(team.agents).map((a) => [a.role, a.provider])).toEqual(
        expect.arrayContaining([
          ["lead", pairing.lead],
          ["worker", pairing.worker],
          ["reviewer", pairing.reviewer],
        ]),
      )
      // Every launch was played to its end, and C3Code sent what was recorded.
      const reports = await w.until("every player's report", () => {
        const found = readdirSync(state).filter((f) => f.endsWith(".report.json"))
        return found.length === files.length ? found : null
      })
      for (const report of reports) {
        const r = JSON.parse(readFileSync(join(state, report), "utf8"))
        expect([report, r.mismatch]).toEqual([report, undefined])
        expect(r.done).toBe(true)
      }
    },
    240_000,
  )
})
