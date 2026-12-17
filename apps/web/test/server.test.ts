/**
 * M7 step 8, the part that needs no M6: the web interface's data layer (rpcBackend + Store)
 * against a real M5 server. The agents are M5's real bridges with fake CLIs behind them
 * (apps/server/test/realBridges.ts, fakeDsh.ts); no model runs and nothing is paid for.
 *
 * Covered: ListProviders matches what the simulated backend declares; a whole team, from
 * the goal to the review, driven only through Store.command, with the Store's copy equal
 * to the server's; the event log complete and in order, with times; M6's repository check,
 * merged changes (GetChanges) and saving to a new branch in a temporary repository; a server
 * restart ends the session and the Store says so instead of retrying.
 */
import { execFileSync } from "node:child_process"
import * as Layer from "effect/Layer"
import * as Socket from "effect/socket/Socket"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import type { UserCommand } from "@c3code/contracts"
import { fakeDsh } from "../../server/test/fakeDsh.ts"
import { World } from "../../server/test/harness.ts"
import { makeT2Repo, PUBLISH_COMMAND, realBridges, t2Goal } from "../../server/test/realBridges.ts"
import { CAPABILITIES } from "../fixtures/providers.ts"
import { pendingItems, planNotices } from "../src/model/team.ts"
import { makeRpcBackend } from "../src/data/rpcBackend.ts"
import { newRequestId } from "../src/data/backend.ts"
import { type State, Store } from "../src/data/store.ts"

let world: World | null = null
let store: Store | null = null
const dirs: Array<string> = []
afterEach(async () => {
  store?.close()
  store = null
  await world?.cleanup()
  world = null
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const start = async () => {
  const dir = mkdtempSync(join(tmpdir(), "c3-web-"))
  const repo = makeT2Repo(mkdtempSync(join(tmpdir(), "c3-web-repo-")))
  dirs.push(dir, repo)
  const bridges = realBridges(dir)
  const options = {
    access: "worker-tools",
    repo,
    readyTimeoutMs: 30_000,
    extraProviders: {
      claude: bridges.claude("fake-t2"),
      codex: bridges.codex("fake-t2"),
      dsh: fakeDsh(join(dir, "dsh-install"), { mode: "t2", log: join(dir, "acp.jsonl") }),
    },
  } as const
  world = new World({ plan: { tasks: [], reviewer: null } })
  await world.start(options)
  return { w: world, options }
}

/** The browser sends a cookie; Node's WebSocket sends the same session as a header. */
const connect = (w: World) => {
  const token = w.userToken
  const webSocket = Layer.succeed(Socket.WebSocketConstructor)(
    (url, protocols) =>
      new globalThis.WebSocket(url, { protocols, headers: { authorization: `Bearer ${token}` } } as never) as never,
  )
  const session = async () => {
    try {
      return (await fetch(w.url("/rpc"), { headers: { authorization: `Bearer ${token}` } })).status === 401
        ? "gone"
        : "ok"
    } catch {
      return "unreachable"
    }
  }
  const s = new Store(
    makeRpcBackend(
      { protocol: "http:", host: `127.0.0.1:${w.port}` },
      { webSocket, session: session as () => Promise<"ok" | "gone" | "unreachable"> },
    ),
  )
  store = s
  return s
}

const until = async <A>(
  s: Store,
  what: string,
  check: (state: State) => A | null | undefined | false,
  timeoutMs = 60_000,
) => {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = check(s.getState())
    if (value !== null && value !== undefined && value !== false) return value
    if (Date.now() > deadline)
      throw new Error(
        `timed out waiting for ${what}\n${JSON.stringify(s.getState().teams.get("team")?.team ?? null, null, 1)}`,
      )
    await new Promise((done) => setTimeout(done, 50))
  }
}

describe("M7 step 8: the web data layer against the real M5 server, simulated agents", () => {
  it("providers, a whole team through Store.command, the full log, and an ended session", async () => {
    const { w, options } = await start()
    const s = connect(w)
    await s.start()
    expect(s.getState().connection).toBe("live")

    // What the server declares is what the simulated backend shows.
    const declared = new Map(s.getState().providers.map((p) => [p.provider, p.capabilities]))
    for (const provider of ["claude", "codex", "dsh", "sim-a", "sim-b"] as const) {
      expect([provider, declared.get(provider)]).toEqual([provider, CAPABILITIES[provider]])
    }

    const command = async (c: UserCommand, teamId = "team") => {
      const outcome = await s.command({ teamId, requestId: newRequestId(), command: c })
      expect([c._tag, outcome]).toEqual([c._tag, expect.objectContaining({ ok: true })])
    }
    const team = () => s.getState().teams.get("team")

    await command({ _tag: "CreateTeam", goal: t2Goal("dsh", "codex"), lead: "claude" })
    const plan = await until(s, "the plan", () => team()?.team.pending)
    expect(plan.plan.tasks.map((t) => t.provider)).toEqual(["dsh", "dsh"])
    // Criterion 7: the notices above the approve button come from what this server declares
    // for dsh, and nothing but the lead has started before the plan is approved.
    const dshNotices = planNotices(plan.plan, s.getState().providers)
      .filter((n) => n.provider === "dsh")
      .map((n) => n.id)
    expect(dshNotices).toEqual(
      expect.arrayContaining(["cooperative-gate", "network-not-sandboxed", "every-action-asks", "content-to-deepseek"]),
    )
    const started = team()!.entries.flatMap((e) => (e.event._tag === "LaunchStarting" ? [e.event.agentId] : []))
    expect(started).toEqual(["lead"])
    // M6: the repository is checked for this version first; every warning kind is acknowledged.
    const inspection = await until(s, "the repository check", () => {
      const i = team()?.team.git?.inspection
      return i?.version === plan.version && i
    })
    expect(inspection.refused).toBeNull()
    const acknowledged = [...new Set(inspection.warnings.map((x) => x.kind))]
    await command({ _tag: "DecidePlan", version: plan.version, approve: true, note: null, acknowledged })

    // Answer what waits, as the interface lists it (model/team.ts): decline publishing,
    // approve the rest, and accept what the recorded tasks need before they are merged.
    const decided = new Set<string>()
    const unconfirmed: Array<string> = []
    const done = await until(
      s,
      "the review",
      () => {
        const state = team()
        if (state === undefined) return null
        for (const item of pendingItems(state.team, state.entries, Date.now())) {
          if (decided.has(item.id)) continue
          decided.add(item.id)
          if (item.kind === "approval") {
            const publish = item.approval.request.command?.includes(PUBLISH_COMMAND) === true
            void command({
              _tag: "DecideApproval",
              approvalId: item.approval.id,
              approve: !publish,
              note: publish ? "not yet" : null,
            })
          } else if (item.kind === "unconfirmed") {
            unconfirmed.push(item.taskId)
            void command({ _tag: "ConfirmUnapproved", taskId: item.taskId })
          } else if (item.kind === "outside" && item.accept) {
            void command({ _tag: "AcceptOutOfScope", taskId: item.taskId })
          } else throw new Error(`unexpected item: ${item.kind}`)
        }
        return state.team.review !== null && state.team
      },
      120_000,
    )
    expect(Object.keys(done.results).toSorted()).toEqual(["count", "publish"])
    expect(done.faults).toEqual([])

    // The Store's copy is the server's: the same snapshot, and every event once, in order.
    // Agents finish their turns just after the review, so compare once the log is quiet.
    let server = await w.read()
    for (let quiet = 0; quiet < 3;) {
      await new Promise((wake) => setTimeout(wake, 200))
      const now = await w.read()
      quiet = now.events.length === server.events.length ? quiet + 1 : 0
      server = now
    }
    await s.refresh("team")
    await until(s, "the log to catch up", () => (team()?.entries.length ?? 0) >= server.events.length)
    const entries = team()!.entries
    expect(entries.map((e) => e.seq)).toEqual(Array.from({ length: entries.length }, (_, i) => i + 1))
    expect(entries.map((e) => e.event._tag)).toEqual(server.events.map((e) => e._tag))
    expect(team()!.team).toEqual(server.team)
    expect(entries.every((e) => e.at !== null)).toBe(true)

    // M6: the merged result, read through GetChanges, then saved to a new branch.
    const git = await until(s, "the merged, reviewed result", () => {
      const g = team()?.team.git
      return g?.review?.status === "current" && g.review.commit === g.merge.commit && g
    })
    const changes = await until(s, "the merged changes", () => {
      const c = team()?.changes
      return c?.commit === git.merge.commit && c
    })
    expect(changes.files.length).toBeGreaterThan(0)
    expect(changes.diff).toContain("diff --git")
    for (const f of changes.files) expect(f.tasks.length).toBeGreaterThan(0)
    await command({ _tag: "SaveResult", branch: "c3code/web-test", newFiles: git.merge.newFiles })
    const saved = await until(s, "the save", () => {
      const save = team()?.team.git?.save
      return save?.status === "saved" && save
    })
    expect(saved.commit).toBe(git.merge.commit)
    const branchHead = execFileSync("git", ["-C", options.repo, "rev-parse", "refs/heads/c3code/web-test"], {
      encoding: "utf8",
    }).trim()
    expect(branchHead).toBe(saved.commit)

    // A restarted server no longer knows this session: the Store says so and stops.
    await w.killServer()
    await w.start(options)
    await until(s, "the ended session", (state) => state.connection === "session-expired", 30_000)
  }, 240_000)
})
