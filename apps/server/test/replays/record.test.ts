/**
 * Makes the replays in this folder from simulated runs of the one-task scenario (scenario.ts).
 * Skipped unless C3_RECORD_REPLAYS=1:
 *
 *   C3_RECORD_REPLAYS=1 corepack pnpm vitest run test/replays/record.test.ts
 *
 * No model runs. The files are labelled "rebuilt, not recorded" (M5 decision 2, option A).
 */
import * as Effect from "effect/Effect"
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, it } from "vitest"
import { fakeDsh } from "../fakeDsh.ts"
import { World } from "../harness.ts"
import { makeT2Repo, realBridges } from "../realBridges.ts"
import { record } from "./record.ts"
import { PAIRINGS, scenario } from "./scenario.ts"

const dirs: Array<string> = []
let world: World | null = null
afterEach(async () => {
  await world?.cleanup()
  world = null
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe.skipIf(process.env.C3_RECORD_REPLAYS !== "1")("make the replays", () => {
  it.each(PAIRINGS.map((p) => [p.name, p] as const))(
    "%s",
    async (name, pairing) => {
      const dir = mkdtempSync(join(tmpdir(), "c3-record-"))
      const repo = makeT2Repo(mkdtempSync(join(tmpdir(), "c3-record-repo-")))
      dirs.push(dir, repo)
      const tee = join(dir, "tee")
      mkdirSync(tee)
      const bridges = realBridges(dir)
      const w = (world = new World({ plan: { tasks: [], reviewer: null } }))
      await w.start({
        access: "worker-tools",
        repo,
        readyTimeoutMs: 30_000,
        extraProviders: {
          claude: bridges.claude("fake-t2"),
          codex: bridges.codex("fake-t2"),
          dsh: fakeDsh(join(dir, "dsh-install"), { mode: "t2", log: join(dir, "acp.jsonl"), tee }),
        },
      })
      await Effect.runPromise(scenario(w, pairing))
      const secrets = w.tokens()
      await w.killServer()
      // The server was killed, so the database may still be in its write-ahead log.
      const copy = join(dir, "copy")
      mkdirSync(copy)
      for (const end of ["", "-wal", "-shm"]) {
        if (existsSync(w.dbPath + end)) cpSync(w.dbPath + end, join(copy, `c3code.db${end}`))
      }
      const out = join(import.meta.dirname, name)
      rmSync(out, { recursive: true, force: true })
      record({ dbPath: join(copy, "c3code.db"), worldDir: w.dir, teeDir: tee, outDir: out, secrets })
    },
    240_000,
  )
})
