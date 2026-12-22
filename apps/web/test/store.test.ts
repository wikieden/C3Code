/** The Store alone, on a backend that fails when told to: what a dropped connection does to a refresh nobody waits for. */
import { afterEach, describe, expect, it, vi } from "vitest"
import { emptyTeam } from "@c3code/core"
import type { Backend, Entry } from "../src/data/backend.ts"
import { Store } from "../src/data/store.ts"

let store: Store | null = null
const unhandled = vi.fn()
process.on("unhandledRejection", unhandled)
afterEach(() => {
  store?.close()
  store = null
  unhandled.mockClear()
})

const setup = () => {
  let failing = false
  let seq = 1
  const watchers: Array<(entry: Entry) => void> = []
  const backend = {
    kind: "server",
    session: async () => "ok",
    listProviders: async () => [],
    listHooks: async () => [],
    listTeams: async () => ["team"],
    getTeam: async () => {
      if (failing) throw new Error("the connection was dropped")
      return { seq: seq++, team: { ...emptyTeam, exists: true } }
    },
    getChanges: async () => null,
    watchTeam: (_id: string, _after: number, onEntry: (entry: Entry) => void) => {
      watchers.push(onEntry)
      return () => {}
    },
    command: async () => ({ ok: true, result: null }),
  } as unknown as Backend
  const s = new Store(backend)
  store = s
  return {
    s,
    fail: (on: boolean) => (failing = on),
    event: () => watchers.at(-1)!({ seq: 100 + watchers.length } as unknown as Entry),
  }
}

describe("a connection dropped during a refresh", () => {
  it("is not left unhandled, and everything is loaded again", async () => {
    const { s, fail, event } = setup()
    await s.start()
    expect(s.getState().connection).toBe("live")
    fail(true)
    event()
    await vi.waitFor(() => expect(s.getState().connection).toBe("reconnecting"))
    // Give Node the time to report a rejection nobody handled.
    await new Promise((done) => setTimeout(done, 50))
    expect(unhandled).not.toHaveBeenCalled()
    fail(false)
    const before = s.getState().teams.get("team")!.seq
    await vi.waitFor(() => expect(s.getState().connection).toBe("live"), { timeout: 5_000 })
    expect(s.getState().teams.get("team")!.seq).toBeGreaterThan(before)
  })

  it("a team made just before it still counts as made", async () => {
    const { s, fail } = setup()
    await s.start()
    fail(true)
    const command = { _tag: "CreateTeam", goal: "g", lead: "claude" } as const
    expect(await s.command({ teamId: "new", requestId: "r", command })).toEqual({ ok: true, result: null })
    expect(s.getState().connection).toBe("reconnecting")
  })
})
