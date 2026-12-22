/**
 * O3: agents in terminals go on while the server restarts, so a step the old server left undone
 * for one of them has to be carried out by the next one. Before, it was retired like the steps of
 * a chat agent, whose process ends with the server: an idle lead never got the messages that
 * waited for it, and a worker that had delivered was never ended, so its work was never recorded.
 */
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { afterEach, describe, expect, it, vi } from "vitest"
import { goal, PAIRINGS } from "../real/m8Scenario.ts"
import { makeRepo } from "../real/m8.ts"
import { World } from "./harness.ts"
import { standInTerminals } from "./m8Terminals.ts"
import { stopWorldPtyd } from "./terminalWorld.ts"

vi.setConfig({ testTimeout: 120_000 })

const worlds: Array<World> = []
const folders: Array<string> = []
afterEach(async () => {
  for (const w of worlds.splice(0)) {
    await stopWorldPtyd(w)
    await w.cleanup()
  }
  for (const f of folders.splice(0)) rmSync(f, { recursive: true, force: true })
})

/** A team with every agent in a terminal, whose server is killed as it begins this step, then started again. */
const killedAt = async (crashAt: string) => {
  const dir = mkdtempSync(join(tmpdir(), "o3-restart-"))
  folders.push(dir)
  const fake = standInTerminals(dir)
  const w = new World({ plan: { tasks: [], reviewer: null }, lifetimeMs: 120_000 })
  worlds.push(w)
  const server = {
    repo: makeRepo(join(dir, "repo")),
    access: "worker-tools" as const,
    extraProviders: fake.providers,
    terminal: { programs: fake.programs },
    providerEnv: fake.providerEnv,
    env: fake.env,
  }
  await w.start({ ...server, crashAt })
  await w.user({
    _tag: "CreateTeam",
    goal: goal(PAIRINGS["claude-codex"], "terminal"),
    lead: "claude",
    leadRuntime: "terminal",
  })
  const planned = await w.untilTeam("the plan", (x) => x.git?.inspection != null && x.pending !== null)
  const approved = await w.user({
    _tag: "DecidePlan",
    version: 1,
    approve: true,
    note: null,
    acknowledged: planned.git!.inspection!.warnings.map((x) => x.kind),
    inTerminal: { tasks: ["cart", "price"], reviewer: true },
  })
  expect(approved.status).toBe(200)
  expect(await w.serverExit()).toBe("SIGKILL")
  await w.start(server)
  return w
}

const retired = (w: World) => {
  const db = new DatabaseSync(w.dbPath, { readOnly: true })
  try {
    return db.prepare("SELECT payload FROM outbox WHERE status = 'retired'").all()
  } finally {
    db.close()
  }
}

describe("O3: the server is killed as it begins a step for an agent in a terminal", () => {
  it("a message for the idle lead is typed by the next server", async () => {
    const w = await killedAt("intent:SendTurn:lead")
    // The lead reads that the plan was approved, and assigns both tasks.
    const team = await w.untilTeam(
      "both workers",
      (x) => x.agents["w-cart"] !== undefined && x.agents["w-price"] !== undefined,
    )
    expect(team.messages.filter((m) => m.kind === "plan-approved").map((m) => m.delivery)).toEqual(["delivered"])
    expect(retired(w)).toEqual([])
  })

  it("a worker that had delivered is ended by the next server, and its work recorded", async () => {
    const w = await killedAt("intent:FinishLaunch:worker")
    const team = await w.untilTeam("a record", (x) => Object.values(x.git?.tasks ?? {}).some((t) => t.record !== null))
    expect(team.status).toBe("active")
    expect(retired(w)).toEqual([])
  })
})
