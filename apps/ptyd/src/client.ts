/**
 * The client side of the ptyd protocol (O1), for the server and later the desktop app.
 * `ensurePtyd` connects to a running ptyd, or starts one detached so it outlives its client.
 * A ptyd that speaks no version in common is never stopped or replaced: it may hold the
 * user's terminals. The caller is told why, and nothing is guessed.
 */
import { spawn } from "node:child_process"
import { closeSync, mkdirSync, openSync } from "node:fs"
import { connect, type Socket } from "node:net"
import { dirname, join } from "node:path"
import * as Schema from "effect/Schema"
import {
  PTYD_PREVIOUS_VERSIONS,
  PTYD_PROTOCOL_VERSION,
  PtydMessage,
  type PtydMessageV1,
  type PtydRequest,
  ptydMessageSchema,
  type PtySignal,
  StrictParse,
  type TerminalInfo,
} from "@c3code/contracts"
import { readLines, writeLine } from "./lines.ts"

const decoders = new Map<number, (input: unknown) => PtydMessage>([
  [PTYD_PROTOCOL_VERSION, (input) => Schema.decodeUnknownSync(PtydMessage)(input, StrictParse)],
  // A version 1 ptyd does not keep modes: its terminals get `modes: null`.
  [1, (input) => fromVersion1(Schema.decodeUnknownSync(ptydMessageSchema(1))(input, StrictParse) as PtydMessageV1)],
])

const add = (info: Omit<TerminalInfo, "modes">): TerminalInfo => ({ ...info, modes: null })

const fromVersion1 = (message: PtydMessageV1): PtydMessage => {
  switch (message._tag) {
    case "Opened":
    case "Attached":
      return { ...message, terminal: add(message.terminal) }
    case "Listed":
      return { ...message, terminals: message.terminals.map(add) }
    default:
      return message
  }
}

/** ptyd answered with a version this client does not speak. */
export class PtydRefused extends Error {
  override readonly name = "PtydRefused"
}
/** ptyd refused one request. */
export class PtydFailed extends Error {
  override readonly name = "PtydFailed"
}

type Answer = Exclude<PtydMessage, { _tag: "Welcome" | "Refused" | "Output" | "Exited" }>
type Body<T extends PtydRequest["_tag"]> = Omit<Extract<PtydRequest, { _tag: T }>, "_tag" | "id">

export interface Attached {
  readonly terminal: TerminalInfo
  readonly start: number
  readonly data: string
  readonly truncated: boolean
}

export class PtydClient {
  private next = 0
  private readonly waiting = new Map<number, { ok: (m: Answer) => void; fail: (e: Error) => void }>()
  private readonly outputs = new Set<(terminalId: string, offset: number, data: string) => void>()
  private readonly exits = new Set<(terminalId: string, exitCode: number | null, signal: number | null) => void>()
  private readonly closes = new Set<() => void>()

  private readonly socket: Socket
  readonly daemonId: string
  readonly daemonPid: number
  readonly version: number

  private constructor(socket: Socket, daemonId: string, daemonPid: number, version: number) {
    this.socket = socket
    this.daemonId = daemonId
    this.daemonPid = daemonPid
    this.version = version
    socket.on("close", () => {
      for (const w of this.waiting.values()) w.fail(new Error("ptyd connection closed"))
      this.waiting.clear()
      for (const f of this.closes) f()
    })
  }

  /** Connects and agrees on a version. Rejects with PtydRefused, or the socket's error. */
  static connect(path: string, timeoutMs = 5000): Promise<PtydClient> {
    return new Promise((done, fail) => {
      const socket = connect(path)
      let settled = false
      const finish = (error: Error | null, client?: PtydClient) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (error !== null) {
          socket.destroy()
          fail(error)
        } else done(client!)
      }
      const timer = setTimeout(() => finish(new Error(`ptyd did not answer on ${path}`)), timeoutMs)
      socket.once("error", (error) => finish(error))
      socket.once("connect", () =>
        writeLine(socket, { _tag: "Hello", versions: [PTYD_PROTOCOL_VERSION, ...PTYD_PREVIOUS_VERSIONS] }),
      )
      let client: PtydClient | null = null
      readLines(socket, (line) => {
        let message: PtydMessage
        try {
          // Welcome and Refused are the same in every version.
          message = decoders.get(client?.version ?? PTYD_PROTOCOL_VERSION)!(JSON.parse(line))
        } catch (error) {
          socket.destroy()
          return finish(new Error(`ptyd sent a message this client cannot read: ${String(error)}`))
        }
        if (client === null) {
          if (message._tag === "Refused") return finish(new PtydRefused(message.reason))
          if (message._tag !== "Welcome") return finish(new Error(`ptyd sent ${message._tag} before Welcome`))
          client = new PtydClient(socket, message.daemonId, message.pid, message.version)
          socket.on("error", () => {})
          return finish(null, client)
        }
        client.receive(message)
      })
    })
  }

  private receive(message: PtydMessage) {
    if (message._tag === "Output") for (const f of this.outputs) f(message.terminalId, message.offset, message.data)
    else if (message._tag === "Exited")
      for (const f of this.exits) f(message.terminalId, message.exitCode, message.signal)
    else if ("id" in message) {
      const w = this.waiting.get(message.id)
      this.waiting.delete(message.id)
      if (w === undefined) return
      if (message._tag === "Failed") w.fail(new PtydFailed(message.reason))
      else w.ok(message)
    }
  }

  private request<T extends Exclude<PtydRequest["_tag"], "Hello">>(tag: T, body: Body<T>): Promise<Answer> {
    const id = this.next++
    return new Promise((ok, fail) => {
      if (this.socket.destroyed) return fail(new Error("ptyd connection closed"))
      this.waiting.set(id, { ok, fail })
      writeLine(this.socket, { _tag: tag, id, ...body })
    })
  }

  async open(body: Body<"Open">): Promise<TerminalInfo> {
    const answer = await this.request("Open", body)
    if (answer._tag !== "Opened") throw new Error(`unexpected ${answer._tag}`)
    return answer.terminal
  }

  async attach(terminalId: string, from: number | null = null): Promise<Attached> {
    const answer = await this.request("Attach", { terminalId, from })
    if (answer._tag !== "Attached") throw new Error(`unexpected ${answer._tag}`)
    return { terminal: answer.terminal, start: answer.start, data: answer.data, truncated: answer.truncated }
  }

  async list(): Promise<ReadonlyArray<TerminalInfo>> {
    const answer = await this.request("List", {})
    if (answer._tag !== "Listed") throw new Error(`unexpected ${answer._tag}`)
    return answer.terminals
  }

  async shutdown(onlyIfIdle: boolean): Promise<boolean> {
    const answer = await this.request("Shutdown", { onlyIfIdle })
    if (answer._tag !== "Stopping") throw new Error(`unexpected ${answer._tag}`)
    return answer.stopping
  }

  detach = async (terminalId: string) => void (await this.request("Detach", { terminalId }))
  write = async (terminalId: string, data: string) => void (await this.request("Write", { terminalId, data }))
  resize = async (terminalId: string, cols: number, rows: number) =>
    void (await this.request("Resize", { terminalId, cols, rows }))
  signal = async (terminalId: string, signal: PtySignal) => void (await this.request("Signal", { terminalId, signal }))
  forget = async (terminalId: string) => void (await this.request("Forget", { terminalId }))

  onOutput(f: (terminalId: string, offset: number, data: string) => void): () => void {
    this.outputs.add(f)
    return () => this.outputs.delete(f)
  }
  onExit(f: (terminalId: string, exitCode: number | null, signal: number | null) => void): () => void {
    this.exits.add(f)
    return () => this.exits.delete(f)
  }
  onClose(f: () => void): () => void {
    this.closes.add(f)
    return () => this.closes.delete(f)
  }

  close(): void {
    this.socket.end()
  }
}

export interface EnsureOptions {
  readonly socket: string
  /** How long to wait for a new ptyd to answer. */
  readonly timeoutMs?: number
  /** Extra arguments for a new ptyd, such as `--max-terminals`. */
  readonly args?: ReadonlyArray<string>
  /** Where a new ptyd writes its log; next to the socket by default. */
  readonly log?: string
}

/** Connects to the ptyd on this socket, or returns null when none runs. Never starts one. */
export const findPtyd = async (socket: string): Promise<PtydClient | null> => {
  try {
    return await PtydClient.connect(socket)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === "ENOENT" || code === "ECONNREFUSED") return null
    throw error
  }
}

const MAIN = join(import.meta.dirname, "main.ts")

/**
 * Node flags for ptyd. Under steady terminal output, V8 keeps enlarging its young
 * generation and never hands the memory back: in a 2-minute run with 10 busy agents ptyd
 * grew from 141 MB to 204 MB while its heap after collection stayed at 23 MB. With a 1 MB
 * young generation it stayed at 111 MB and moved as much output (test/soak.test.ts).
 */
export const PTYD_NODE_FLAGS: ReadonlyArray<string> = ["--max-semi-space-size=1"]

/**
 * Connects to the ptyd on `socket`, starting one if none answers. `started`: this call
 * started it. A ptyd with no version in common rejects with PtydRefused and is left alone.
 */
export const ensurePtyd = async (options: EnsureOptions): Promise<{ client: PtydClient; started: boolean }> => {
  const running = await findPtyd(options.socket)
  if (running !== null) return { client: running, started: false }
  mkdirSync(dirname(options.socket), { recursive: true, mode: 0o700 })
  const log = openSync(options.log ?? join(dirname(options.socket), "ptyd.log"), "a", 0o600)
  try {
    const child = spawn(
      process.execPath,
      [...PTYD_NODE_FLAGS, MAIN, "--socket", options.socket, ...(options.args ?? [])],
      {
        detached: true,
        stdio: ["ignore", log, log],
        env: process.env,
      },
    )
    child.unref()
  } finally {
    closeSync(log)
  }
  const deadline = Date.now() + (options.timeoutMs ?? 10_000)
  for (;;) {
    try {
      return { client: await PtydClient.connect(options.socket), started: true }
    } catch (error) {
      if (error instanceof PtydRefused || Date.now() > deadline) throw error
      await new Promise((done) => setTimeout(done, 50))
    }
  }
}
