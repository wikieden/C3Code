/**
 * The simulated backend, for `pnpm dev` and the tests. It is never in the built app (a test
 * checks the build). It answers like the server: requests are decoded strictly with the
 * contracts, snapshots must decode too, and results travel as copies, as over the wire.
 */
import * as Schema from "effect/Schema"
import { StrictParse, TeamSnapshot, UserRequest } from "@c3code/contracts"
import type { Backend, CommandOutcome } from "../src/data/backend.ts"
import { PROVIDERS } from "./providers.ts"
import { SCENE_NAMES, type SceneName, buildScene } from "./scenes.ts"
import { MockWorld } from "./world.ts"

const wire = <A>(value: A): A => structuredClone(value)
const later = <A>(value: () => A, ms = 0): Promise<A> =>
  new Promise((resolve, reject) =>
    setTimeout(() => {
      try {
        resolve(value())
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    }, ms),
  )

const NO_TERMINAL: CommandOutcome = { ok: false, reason: "no terminal" }

const decodeRequest = Schema.decodeUnknownSync(UserRequest, StrictParse)
const checkSnapshot = Schema.decodeUnknownSync(TeamSnapshot, StrictParse)

export interface MockOptions {
  readonly scene: SceneName
  /** How long each simulated step takes, in milliseconds. 0 runs everything at once. */
  readonly delay: number
}

export const readOptions = (search: string): MockOptions => {
  const params = new URLSearchParams(search)
  const scene = params.get("scene") ?? "empty"
  const delay = Number(params.get("delay") ?? "350")
  return {
    scene: (SCENE_NAMES as ReadonlyArray<string>).includes(scene) ? (scene as SceneName) : "empty",
    delay: Number.isFinite(delay) && delay >= 0 ? delay : 350,
  }
}

export const makeMockBackend = (options: MockOptions): { backend: Backend; world: MockWorld } => {
  const world = buildScene(options.scene, new MockWorld(() => new Date().toISOString()))
  // Runs the world's jobs one at a time, like the server's outbox and the agents would.
  let timer: ReturnType<typeof setTimeout> | null = null
  const pump = () => {
    if (timer !== null) return
    timer = setTimeout(() => {
      timer = null
      if (world.step() && world.hasWork()) pump()
    }, options.delay)
  }
  world.onWork = pump
  if (world.hasWork()) pump()

  const backend: Backend = {
    kind: "mock",
    session: () => Promise.resolve("ok"),
    listTeams: () => later(() => wire(world.teamIds())),
    listProviders: () => later(() => wire(PROVIDERS)),
    getTeam: (teamId) => later(() => wire(checkSnapshot(world.snapshot(teamId)))),
    watchTeam: (teamId, afterSeq, onEntry) => {
      let open = true
      const past = world.entries(teamId, afterSeq)
      let last = afterSeq
      const deliver = (entry: (typeof past)[number]) => {
        if (!open || entry.seq <= last) return
        last = entry.seq
        onEntry(wire(entry))
      }
      // Subscribe first, then send the saved events, as the server does.
      const stop = world.watch(teamId, (entry) => setTimeout(() => deliver(entry), 0))
      setTimeout(() => past.forEach(deliver), 0)
      return () => {
        open = false
        stop()
      }
    },
    command: (request) =>
      later((): CommandOutcome => {
        let decoded
        try {
          decoded = decodeRequest(wire(request))
        } catch {
          return { ok: false, reason: "the request does not match the contract" }
        }
        return wire(world.user(decoded))
      }),
    getChanges: (teamId) => later(() => wire(world.changes(teamId))),
    watchTerminal: ({ teamId, agentId, from }, onFrame, onEnd) => {
      const terminal = world.terminals.get(`${teamId}/${agentId}`)
      if (terminal !== undefined) return terminal.watch(from, onFrame, onEnd)
      let open = true
      setTimeout(() => {
        if (open) void onFrame({ _tag: "Absent", reason: "no-terminal" }).then(() => open && onEnd({ _tag: "closed" }))
      }, 0)
      return () => (open = false)
    },
    listHooks: () => later(() => wire(world.hooks.list())),
    planHooks: (provider, action) => later(() => wire(world.hooks.plan(provider, action)), options.delay),
    applyHooks: (changes) => later(() => wire(world.hooks.apply(changes)), options.delay),
    writeTerminal: ({ teamId, agentId, launchId, data }) =>
      later(() => world.terminals.get(`${teamId}/${agentId}`)?.write(launchId, data) ?? NO_TERMINAL),
    resizeTerminal: ({ teamId, agentId, launchId, cols, rows }) =>
      later(() => world.terminals.get(`${teamId}/${agentId}`)?.resize(launchId, cols, rows) ?? NO_TERMINAL),
  }
  return { backend, world }
}

/** What the tests may drive in the browser, in development builds only. */
export interface MockHook {
  readonly world: MockWorld
  readonly scenes: ReadonlyArray<string>
}
