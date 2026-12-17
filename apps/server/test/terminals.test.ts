/**
 * O2: an agent's terminal, from ptyd through the server to a page (app/terminals.ts).
 * First the reader alone with a stand-in ptyd connection, for the orders real timing rarely
 * gives; then a real server and a real ptyd over the user's WebSocket RPC.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Layer from "effect/Layer"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { TerminalFrame, TerminalInfo, TerminalPosition } from "@c3code/contracts"
import { type TerminalConnection, TerminalHost } from "../src/app/ports.ts"
import { Terminals as TerminalsService } from "../src/app/services.ts"
import { TeamStore } from "../src/app/store/TeamStore.ts"
import * as Terminals from "../src/app/terminals.ts"
import * as TerminalWatch from "../src/app/terminalWatch.ts"
import { plan, task, World } from "./harness.ts"
import { rpcClient } from "./rpcClient.ts"
import { openTerminal, startTestPtyd, type TestPtyd } from "./terminalWorld.ts"

vi.setConfig({ testTimeout: 60_000 })
const { MAX_FRAME, MAX_WAITING, TerminalReader } = Terminals

/** A ptyd connection whose terminal "l1" prints what the test says. */
const standIn = (daemonId = "d1") => {
  const state = { kept: "", start: 0, exited: false, attaches: [] as Array<number | null>, closed: false }
  const outputs = new Set<(id: string, offset: number, data: string) => void>()
  const closes = new Set<() => void>()
  const info = (): TerminalInfo => ({
    terminalId: "l1",
    pid: 1,
    file: "/bin/sh",
    cwd: "/",
    cols: 80,
    rows: 24,
    state: state.exited ? "exited" : "running",
    exitCode: state.exited ? 0 : null,
    signal: null,
    startedAt: "",
    end: state.start + state.kept.length,
    modes: null,
  })
  let beforeAnswer: (() => void) | null = null
  const connection = {
    daemonId,
    attach: async (id: string, from?: number | null) => {
      if (id !== "l1") throw new Error("no terminal")
      state.attaches.push(from ?? null)
      beforeAnswer?.()
      const start = Math.max(from ?? state.start, state.start)
      return {
        terminal: info(),
        start,
        data: state.kept.slice(start - state.start),
        truncated: from != null && from < state.start,
      }
    },
    onOutput: (f: (id: string, offset: number, data: string) => void) => {
      outputs.add(f)
      return () => outputs.delete(f)
    },
    onExit: () => () => {},
    onClose: (f: () => void) => {
      closes.add(f)
      return () => closes.delete(f)
    },
    close: () => {
      state.closed = true
    },
  } as unknown as TerminalConnection
  const print = (data: string) => {
    const offset = state.start + state.kept.length
    state.kept += data
    for (const f of outputs) f("l1", offset, data)
  }
  return {
    connection,
    state,
    print,
    drop: () => closes.forEach((f) => f()),
    beforeAnswer: (f: () => void) => (beforeAnswer = f),
  }
}

const absent = async (find: () => Promise<TerminalConnection | null>, launch: string) =>
  new TerminalReader(find, launch, null).next()

const text = (frames: ReadonlyArray<TerminalFrame | null>) =>
  frames.map((f) => (f !== null && "data" in f ? f.data : "")).join("")

describe("reading a terminal for a page", () => {
  it("gives what is kept, then new output, each character once and in order", async () => {
    const t = standIn()
    t.print("before ")
    // Output that arrives while ptyd is answering is in the answer too: it must not show twice.
    t.beforeAnswer(() => t.print("during "))
    const reader = new TerminalReader(async () => t.connection, "l1", null)
    const first = await reader.next()
    expect(first).toMatchObject({ _tag: "Opened", reset: true, truncated: false, offset: 0, cols: 80, rows: 24 })
    expect(first).toMatchObject({ liveFrom: "before during ".length })
    t.print("after ")
    t.print("and on")
    const second = await reader.next()
    expect(text([first, second])).toBe("before during after and on")
    reader.close()
    expect(await reader.next()).toBeNull()
    expect(t.state.closed).toBe(true)
  })

  it("splits long output without losing or halving a character", async () => {
    const t = standIn()
    const long = `${"x".repeat(MAX_FRAME - 1)}😀${"y".repeat(MAX_FRAME)}`
    t.print(long)
    const reader = new TerminalReader(async () => t.connection, "l1", null)
    const frames = [await reader.next(), await reader.next(), await reader.next()]
    expect(text(frames)).toBe(long)
    for (const f of frames) expect("data" in f! && f.data.length).toBeLessThanOrEqual(MAX_FRAME)
    reader.close()
  })

  it("keeps only so much for a page that falls behind, and reads the rest again from ptyd", async () => {
    const t = standIn()
    const reader = new TerminalReader(async () => t.connection, "l1", null)
    await reader.next()
    const piece = "z".repeat(64 * 1024)
    const pieces = Math.ceil(MAX_WAITING / piece.length) + 4
    for (let i = 0; i < pieces; i++) t.print(piece)
    let got = 0
    for (let guard = 0; got < pieces * piece.length && guard < 100; guard++) {
      const f = await reader.next()
      if (f !== null && "data" in f) {
        expect(f.offset).toBe(got)
        expect(f._tag === "Opened" && f.reset).toBe(false)
        // Late, but live: the page must go on taking keys, or Ctrl+C would not stop a flood.
        if (f._tag === "Opened") expect(f.liveFrom).toBe(f.offset)
        got += f.data.length
      }
    }
    expect(got).toBe(pieces * piece.length)
    expect(t.state.attaches).toEqual([null, 0])
    reader.close()
  })

  it("says so when ptyd dropped output the page had not seen", async () => {
    const t = standIn()
    t.state.start = 500
    t.state.kept = "rest"
    const from: TerminalPosition = { daemonId: "d1", launchId: "l1", offset: 100 }
    const reader = new TerminalReader(async () => t.connection, "l1", from)
    expect(await reader.next()).toMatchObject({ _tag: "Opened", reset: true, truncated: true, offset: 500 })
    reader.close()
  })

  it("continues after a dropped connection to the same ptyd, and ends when ptyd is another or gone", async () => {
    const t = standIn()
    let found: TerminalConnection | null = t.connection
    const reader = new TerminalReader(async () => found, "l1", null)
    t.print("one ")
    const first = await reader.next()
    t.drop()
    t.state.kept += "two"
    const again = await reader.next()
    expect(again).toMatchObject({ _tag: "Opened", reset: false, offset: 4, data: "two" })
    expect(text([first, again])).toBe("one two")
    found = null
    t.drop()
    expect(await reader.next()).toEqual({ _tag: "Absent", reason: "disconnected" })
    expect(await reader.next()).toBeNull()
  })

  it("tells an agent without a terminal from a ptyd that cannot be used", async () => {
    const t = standIn()
    expect(await absent(async () => null, "l1")).toEqual({ _tag: "Absent", reason: "no-terminal" })
    expect(await absent(async () => t.connection, "l2")).toEqual({ _tag: "Absent", reason: "no-terminal" })
    expect(await absent(() => Promise.reject(new Error("other version")), "l1")).toEqual({
      _tag: "Absent",
      reason: "unavailable",
    })
  })
})

describe("a page that goes away", () => {
  it("leaves no ptyd connection behind", async () => {
    const t = standIn()
    const store = { snapshot: () => Effect.succeed({ seq: 1, team: { agents: { lead: { launchId: "l1" } } } }) }
    const services = Terminals.layer.pipe(
      Layer.provide(TerminalWatch.layer),
      Layer.provide(Layer.succeed(TeamStore, store as never)),
      Layer.provide(
        Layer.succeed(TerminalHost, {
          connect: () => Promise.reject(new Error("a look must not start ptyd")),
          find: async () => t.connection,
        }),
      ),
    )
    const frames: Array<TerminalFrame> = []
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const terminals = Context.get(yield* Layer.build(services), TerminalsService)
          const page = yield* Effect.forkChild(
            terminals
              .watch("team", "lead", null)
              .pipe(Stream.runForEach((f) => Effect.sync(() => void frames.push(f)))),
          )
          // Waiting for output that does not come.
          while (frames.length === 0) yield* Effect.sleep(5)
          yield* Effect.sleep(20)
          expect(t.state.closed).toBe(false)
          yield* Fiber.interrupt(page)
          expect(t.state.closed).toBe(true)
        }),
      ),
    )
  })
})

let world: World | undefined
let ptyd: TestPtyd | undefined
afterEach(async () => {
  await ptyd?.stop()
  ptyd = undefined
  await world?.cleanup()
  world = undefined
})

const startWorld = async () => {
  const w = (world = new World({ plan: plan([task("api")]), lifetimeMs: 60_000 }))
  await w.start()
  expect((await w.user({ _tag: "CreateTeam", goal: "build the thing", lead: "sim-a" })).status).toBe(200)
  await w.untilTeam("the lead to run", (t) => t.agents.lead?.launchId != null && t.agents.lead.process === "running")
  return w
}

/** Watches on its own connection, as a page does, until `stop`. */
const watch = (w: World, from: TerminalPosition | null = null, agentId = "lead") => {
  const frames: Array<TerminalFrame> = []
  const fiber = Effect.runFork(
    Effect.scoped(
      Effect.gen(function* () {
        const client = yield* rpcClient(w.port, w.userToken)
        yield* client
          .WatchTerminal({ teamId: "team", agentId, from })
          .pipe(Stream.runForEach((f) => Effect.sync(() => frames.push(f))))
      }),
    ),
  )
  return { frames, stop: () => Effect.runPromise(Fiber.interrupt(fiber)), over: () => fiber.pollUnsafe() !== undefined }
}

type Client = Effect.Success<ReturnType<typeof rpcClient>>
const call = (w: World, f: (client: Client) => Effect.Effect<void, unknown>) =>
  Effect.runPromise(Effect.scoped(Effect.flatMap(rpcClient(w.port, w.userToken), f)))

const filesUnder = (dir: string): Array<string> =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    const stat = statSync(path, { throwIfNoEntry: false })
    return stat === undefined ? [] : stat.isDirectory() ? filesUnder(path) : stat.isFile() ? [path] : []
  })

describe("an agent's terminal over the user's RPC", () => {
  it("shows output, takes typing and sizes, and continues from where a page stopped", async () => {
    const w = await startWorld()
    ptyd = await startTestPtyd(w)
    await openTerminal(w, ptyd, "lead", "/bin/sh", [])
    const launchId = (await w.team()).agents.lead!.launchId!
    const target = { teamId: "team", agentId: "lead", launchId }

    const page = watch(w)
    await w.until("the terminal", () => page.frames.some((f) => f._tag === "Opened"))
    await call(w, (c) => c.WriteTerminal({ ...target, data: "echo typed-$((40+2))-secretword\r" }))
    await w.until("the echo", () => text(page.frames).includes("typed-42-secretword"))
    await call(w, (c) => c.ResizeTerminal({ ...target, cols: 101, rows: 31 }))
    await call(w, (c) => c.WriteTerminal({ ...target, data: "stty size\r" }))
    await w.until("the size", () => text(page.frames).includes("31 101"))
    await page.stop()

    const opened = page.frames.find((f) => f._tag === "Opened")!
    const last = page.frames.findLast((f) => "data" in f) as { offset: number; data: string }
    const position = {
      daemonId: opened._tag === "Opened" ? opened.daemonId : "",
      launchId,
      offset: last.offset + last.data.length,
    }
    await call(w, (c) => c.WriteTerminal({ ...target, data: "echo while-$((1+1))-away\r" }))
    const back = watch(w, position)
    await w.until("what it missed", () => text(back.frames).includes("while-2-away"))
    expect(back.frames[0]).toMatchObject({ _tag: "Opened", reset: false, offset: position.offset })
    expect(text(back.frames)).not.toContain("typed-42")

    await call(w, (c) => c.WriteTerminal({ ...target, data: "exit 3\r" }))
    await w.until("the exit", () => back.frames.some((f) => f._tag === "Exited"))
    expect(back.frames.at(-1)).toEqual({ _tag: "Exited", exitCode: 3, signal: null })
    await w.until("the watch to end", back.over)

    // Neither the output nor what was typed is kept by the server: not in the store, not in a log.
    for (const file of filesUnder(w.dir)) expect(readFileSync(file).includes("secretword"), file).toBe(false)
    expect(w.output).not.toContain("secretword")
  })

  it("refuses typing for another launch or an unknown agent", async () => {
    const w = await startWorld()
    ptyd = await startTestPtyd(w)
    await openTerminal(w, ptyd, "lead", "/bin/cat", [])
    const launchId = (await w.team()).agents.lead!.launchId!
    const write = (agentId: string, launch: string) =>
      call(w, (c) => c.WriteTerminal({ teamId: "team", agentId, launchId: launch, data: "x" }))
    await expect(write("lead", "an-older-launch")).rejects.toMatchObject({ reason: "that launch has ended" })
    await expect(write("nobody", launchId)).rejects.toMatchObject({ reason: "no such agent" })
    await write("lead", launchId)
  })

  it("never starts ptyd for a look, and ends with 'disconnected' when ptyd stops", async () => {
    const w = await startWorld()
    const before = watch(w)
    await w.until("the answer", before.over)
    expect(before.frames).toEqual([{ _tag: "Absent", reason: "no-terminal" }])
    expect(existsSync(join(w.dataDir, "ptyd", "ptyd.sock"))).toBe(false)

    ptyd = await startTestPtyd(w)
    await openTerminal(w, ptyd, "lead", "/bin/cat", [])
    const page = watch(w)
    await w.until("the terminal", () => page.frames.length > 0)
    process.kill(ptyd.pid, "SIGKILL")
    await w.until("the end", page.over)
    expect(page.frames.at(-1)).toEqual({ _tag: "Absent", reason: "disconnected" })
    // Nothing was started in its place.
    const after = watch(w)
    await w.until("the answer", after.over)
    expect(after.frames).toEqual([{ _tag: "Absent", reason: "no-terminal" }])
  })
})
