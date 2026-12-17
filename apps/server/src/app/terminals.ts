/**
 * O2: agents' terminals for the interface. A page names a team and an agent; this finds the
 * terminal of the agent's current launch (a terminal is named by its launch id), so a page
 * can reach no other terminal. It never starts ptyd or a terminal.
 *
 * Reading: every watch has its own ptyd connection, and gives the next piece only when the
 * page has taken the last one. A page that falls behind does not make the server keep output
 * without end: past MAX_WAITING the waiting output is dropped here and read again from ptyd,
 * which keeps a fixed amount per terminal (resource budget, COMBINED-DESIGN 1.3).
 *
 * Neither output nor typed text is written to the event store or a log; O4 saves only that
 * something was typed (terminalWatch.ts).
 *
 * O3: a launch's id is saved before its terminal opens (every step is saved before it is
 * done), so a page may ask for a terminal that does not exist yet, or before ptyd runs. While
 * that launch is still starting, the watch looks again instead of saying there is none
 * (ARCHITECTURE-PLAN, O2's open point 4).
 */
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Stream from "effect/Stream"
import { Rejected, type TerminalFrame, type TerminalPosition } from "@c3code/contracts"
import { own } from "@c3code/core"
import { type TerminalConnection, TerminalHost } from "./ports.ts"
import { Terminals } from "./services.ts"
import { TeamStore } from "./store/TeamStore.ts"
import { TerminalWatch } from "./terminalWatch.ts"

/** Output waiting for one page, in characters, before it is dropped and read again from ptyd. */
export const MAX_WAITING = 1024 * 1024
/** Most output in one frame, in characters. */
export const MAX_FRAME = 128 * 1024
/** How often a watch looks again for a terminal whose launch is still starting. */
export const STARTING_RETRY_MS = 200

type Finder = () => Promise<TerminalConnection | null>

/** Reads one terminal for one page, a frame at a time. */
export class TerminalReader {
  private readonly find: Finder
  private readonly launchId: string
  private from: TerminalPosition | null
  private connection: TerminalConnection | null = null
  private waiting: Array<{ readonly offset: number; readonly data: string }> = []
  private waitingLength = 0
  private behind = false
  private lost = false
  private done = false
  private exit: { readonly exitCode: number | null; readonly signal: number | null } | null = null
  /** Offset just past the last output given out. */
  private given = 0
  /** A first answer was given: from then on, output the page gets late is still live. */
  private begun = false
  private wake: () => void = () => {}

  constructor(find: Finder, launchId: string, from: TerminalPosition | null) {
    this.find = find
    this.launchId = launchId
    this.from = from
  }

  close(): void {
    this.done = true
    this.connection?.close()
    this.connection = null
    this.wake()
  }

  /** The next frame, as soon as there is one. Null when the watch is over. */
  async next(): Promise<TerminalFrame | null> {
    while (!this.done) {
      if (this.connection === null) return this.open()
      if (this.behind) return this.catchUp(this.connection)
      const first = this.waiting.shift()
      if (first !== undefined) return this.output(first)
      if (this.exit !== null) {
        const exit = this.exit
        this.close()
        return { _tag: "Exited", ...exit }
      }
      if (this.lost) {
        // ptyd stopped, or cut this connection off. Looking again tells which.
        this.from = { daemonId: this.connection.daemonId, launchId: this.launchId, offset: this.given }
        this.connection = null
        await new Promise((resume) => setTimeout(resume, 200))
        continue
      }
      await new Promise<void>((resume) => (this.wake = resume))
    }
    return null
  }

  private output(first: { readonly offset: number; readonly data: string }): TerminalFrame {
    let data = first.data
    // Small pieces that are already here go out together.
    while (this.waiting.length > 0 && data.length + this.waiting[0]!.data.length <= MAX_FRAME) {
      data += this.waiting.shift()!.data
    }
    if (data.length > MAX_FRAME) {
      const cut = cutAt(data, MAX_FRAME)
      this.waiting.unshift({ offset: first.offset + cut, data: data.slice(cut) })
      data = data.slice(0, cut)
    }
    this.waitingLength -= data.length
    this.given = first.offset + data.length
    return { _tag: "Output", offset: first.offset, data }
  }

  private absent(reason: "no-terminal" | "disconnected" | "unavailable"): TerminalFrame {
    this.close()
    return { _tag: "Absent", reason }
  }

  private async open(): Promise<TerminalFrame | null> {
    // The page was already showing this launch's terminal: then it is gone, not missing.
    const gone = this.from?.launchId === this.launchId ? "disconnected" : "no-terminal"
    let connection: TerminalConnection | null
    try {
      connection = await this.find()
    } catch {
      return this.absent("unavailable")
    }
    if (this.done) {
      connection?.close()
      return null
    }
    if (connection === null) return this.absent(gone)
    this.connection = connection
    this.lost = false
    connection.onOutput((id, offset, data) => {
      if (id !== this.launchId || this.behind) return
      this.waiting.push({ offset, data })
      this.waitingLength += data.length
      if (this.waitingLength > MAX_WAITING) this.drop()
      this.wake()
    })
    connection.onExit((id, exitCode, signal) => {
      if (id !== this.launchId) return
      this.exit = { exitCode, signal }
      this.wake()
    })
    connection.onClose(() => {
      if (this.connection !== connection) return
      this.lost = true
      this.wake()
    })
    const from =
      this.from !== null && this.from.daemonId === connection.daemonId && this.from.launchId === this.launchId
        ? this.from.offset
        : null
    return this.attach(connection, from, gone)
  }

  private drop(): void {
    this.waiting = []
    this.waitingLength = 0
    this.behind = true
  }

  private catchUp(connection: TerminalConnection): Promise<TerminalFrame | null> {
    this.behind = false
    return this.attach(connection, this.given, "disconnected")
  }

  private async attach(
    connection: TerminalConnection,
    from: number | null,
    gone: "no-terminal" | "disconnected",
  ): Promise<TerminalFrame | null> {
    let kept: Awaited<ReturnType<TerminalConnection["attach"]>>
    try {
      kept = await connection.attach(this.launchId, from)
    } catch {
      if (this.done) return null
      if (this.lost) return this.next()
      return this.absent(gone)
    }
    if (this.done) return null
    const { terminal, start, data } = kept
    const end = start + data.length
    // Output that arrived before the answer is in the answer already.
    this.waiting = this.waiting.filter((w) => w.offset >= end)
    const cut = data.length > MAX_FRAME ? cutAt(data, MAX_FRAME) : data.length
    if (cut < data.length) this.waiting.unshift({ offset: start + cut, data: data.slice(cut) })
    this.waitingLength = this.waiting.reduce((n, w) => n + w.data.length, 0)
    this.given = start + cut
    if (terminal.state === "exited") this.exit = { exitCode: terminal.exitCode, signal: terminal.signal }
    const truncated = start > (from ?? 0)
    const liveFrom = this.begun ? start : end
    this.begun = true
    return {
      _tag: "Opened",
      daemonId: connection.daemonId,
      launchId: this.launchId,
      reset: from === null || truncated,
      truncated,
      cols: terminal.cols,
      rows: terminal.rows,
      offset: start,
      data: data.slice(0, cut),
      modes: terminal.modes,
      liveFrom,
    }
  }
}

/** A cut near `at` that does not split a character made of two code units. */
const cutAt = (text: string, at: number) => (/[\uDC00-\uDFFF]/.test(text.charAt(at)) ? at - 1 : at)

export const layer = Layer.effect(
  Terminals,
  Effect.gen(function* () {
    const store = yield* TeamStore
    const host = yield* TerminalHost
    const terminalWatch = yield* TerminalWatch

    const agentOf = Effect.fnUntraced(function* (teamId: string, agentId: string) {
      const { team } = yield* store
        .snapshot(teamId)
        .pipe(Effect.catchTags({ SqlError: Effect.die, SchemaError: Effect.die }))
      const agent = own(team.agents, agentId)
      if (agent === undefined) return yield* new Rejected({ reason: "no such agent" })
      return agent
    })

    // One connection for typing and resizing, made when first needed.
    let commands: Promise<TerminalConnection | null> | null = null
    const connection = () => {
      commands ??= host.find().then(
        (found) => {
          found?.onClose(() => (commands = null))
          if (found === null) commands = null
          return found
        },
        (error: unknown) => {
          commands = null
          throw error
        },
      )
      return commands
    }
    yield* Effect.addFinalizer(() =>
      Effect.promise(async () => (await commands?.catch(() => null))?.close()).pipe(Effect.asVoid),
    )

    /** One request to the terminal of exactly this launch. A failed one is never sent again. */
    const ask = Effect.fnUntraced(function* (
      teamId: string,
      agentId: string,
      launchId: string,
      request: (to: TerminalConnection) => Promise<void>,
      /** What the user typed, if this is typing. */
      keys: string | null = null,
    ) {
      const agent = yield* agentOf(teamId, agentId)
      if (agent.launchId !== launchId) return yield* new Rejected({ reason: "that launch has ended" })
      if (keys !== null) yield* terminalWatch.keys(teamId, agent, launchId, keys)
      yield* Effect.tryPromise({
        try: async () => {
          const to = await connection()
          if (to === null) throw new Error("ptyd is not running")
          await request(to)
        },
        // ptyd's reasons name the terminal, never what was typed.
        catch: (error) => new Rejected({ reason: error instanceof Error ? error.message : "the terminal failed" }),
      })
    })

    /** Whether this launch is still the agent's and still starting in a terminal. */
    const starting = (teamId: string, agentId: string, launchId: string) =>
      store.snapshot(teamId).pipe(
        Effect.map(({ team }) => {
          const agent = own(team.agents, agentId)
          return agent?.launchId === launchId && agent.process === "starting" && agent.runtime === "terminal"
        }),
        Effect.orElseSucceed(() => false),
      )

    const read = (launchId: string, from: TerminalPosition | null): Stream.Stream<TerminalFrame> =>
      Stream.unwrap(
        Effect.gen(function* () {
          const reader = yield* Effect.acquireRelease(
            Effect.sync(() => new TerminalReader(host.find, launchId, from)),
            (r) => Effect.sync(() => r.close()),
          )
          return Stream.unfold(reader, (r) =>
            Effect.map(
              Effect.promise(() => r.next()),
              (frame) => (frame === null ? undefined : ([frame, r] as const)),
            ),
          )
        }),
      )

    /** Reads the launch's terminal; one not there yet is looked for again while its launch starts. */
    const readOrWait = (
      teamId: string,
      agentId: string,
      launchId: string,
      from: TerminalPosition | null,
    ): Stream.Stream<TerminalFrame> =>
      read(launchId, from).pipe(
        Stream.flatMap((frame) =>
          frame._tag === "Absent" && frame.reason === "no-terminal"
            ? Stream.unwrap(
                Effect.gen(function* () {
                  if (!(yield* starting(teamId, agentId, launchId))) return Stream.succeed(frame)
                  yield* Effect.sleep(STARTING_RETRY_MS)
                  return readOrWait(teamId, agentId, launchId, from)
                }),
              )
            : Stream.succeed(frame),
        ),
      )

    return {
      watch: (teamId, agentId, from) =>
        Stream.unwrap(
          Effect.gen(function* () {
            const { launchId } = yield* agentOf(teamId, agentId)
            if (launchId === null) return Stream.succeed<TerminalFrame>({ _tag: "Absent", reason: "no-terminal" })
            return readOrWait(teamId, agentId, launchId, from)
          }),
        ),
      // O4: never in the middle of a message C3Code types.
      write: (teamId, agentId, launchId, data) =>
        terminalWatch.typing(
          launchId,
          ask(teamId, agentId, launchId, (to) => to.write(launchId, data), data),
        ),
      resize: (teamId, agentId, launchId, cols, rows) =>
        ask(teamId, agentId, launchId, (to) => to.resize(launchId, cols, rows)),
    } satisfies Context.Service.Shape<typeof Terminals>
  }),
)
