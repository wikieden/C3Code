/**
 * ptyd (O1): the process that holds every terminal, so they outlive the server and the
 * desktop app. It knows terminals only: never teams, tasks or agents.
 *
 * Resource budget (COMBINED-DESIGN 1.3), each covered by a test:
 *   - each terminal keeps at most `bufferChars` of output;
 *   - at most `maxTerminals` run at once; past it, Open is refused;
 *   - at most `maxExited` exited terminals are kept for clients to read; older ones go;
 *   - a client that does not read its output (more than `maxQueuedBytes` waiting) is
 *     disconnected, and can attach again from where it was;
 *   - a program that fails to start is reported once; ptyd never starts it again by itself.
 */
import { randomUUID } from "node:crypto"
import { accessSync, constants, statSync } from "node:fs"
import { delimiter, isAbsolute, join } from "node:path"
import { createServer, type Server, type Socket } from "node:net"
import * as Schema from "effect/Schema"
import * as pty from "node-pty"
import {
  PTYD_PREVIOUS_VERSIONS,
  PTYD_PROTOCOL_VERSION,
  PtydRequest,
  type PtydMessage,
  type PtydMessageV1,
  type PtySignal,
  StrictParse,
  type TerminalInfo,
} from "@c3code/contracts"
import { OutputBuffer } from "./buffer.ts"
import { publish, type Published } from "./endpoint.ts"
import { readLines, writeLine } from "./lines.ts"
import { Screen } from "./screen.ts"

export interface DaemonOptions {
  readonly socket: string
  readonly maxTerminals?: number
  readonly bufferChars?: number
  readonly maxExited?: number
  readonly maxQueuedBytes?: number
  readonly log?: (line: string) => void
}

export const DEFAULTS = {
  maxTerminals: 32,
  bufferChars: 1024 * 1024,
  maxExited: 16,
  maxQueuedBytes: 16 * 1024 * 1024,
} as const

/** Versions this ptyd speaks, newest first. */
const SPOKEN = [PTYD_PROTOCOL_VERSION, ...PTYD_PREVIOUS_VERSIONS]

interface Terminal {
  /** Without `modes`, which `infoOf` adds as they are now. */
  info: Omit<TerminalInfo, "modes">
  readonly pty: pty.IPty
  /** O3: answers the program's questions and remembers its modes (screen.ts). */
  readonly screen: Screen
  readonly output: OutputBuffer
  readonly attached: Set<Connection>
  exitedAt: number | null
}

interface Connection {
  readonly socket: Socket
  version: number | null
}

const decode = Schema.decodeUnknownSync(PtydRequest)

export class Daemon {
  readonly daemonId = randomUUID()
  private readonly terminals = new Map<string, Terminal>()
  private readonly connections = new Set<Connection>()
  private readonly server: Server
  private readonly limits: Required<Omit<DaemonOptions, "socket" | "log">>
  private readonly log: (line: string) => void
  private stopping = false
  /** Resolves when ptyd has stopped. */
  readonly stopped: Promise<void>
  private resolveStopped!: () => void

  readonly options: DaemonOptions

  constructor(options: DaemonOptions) {
    this.options = options
    this.limits = {
      maxTerminals: options.maxTerminals ?? DEFAULTS.maxTerminals,
      bufferChars: options.bufferChars ?? DEFAULTS.bufferChars,
      maxExited: options.maxExited ?? DEFAULTS.maxExited,
      maxQueuedBytes: options.maxQueuedBytes ?? DEFAULTS.maxQueuedBytes,
    }
    this.log = options.log ?? ((line) => console.log(`${new Date().toISOString()} ${line}`))
    this.server = createServer((socket) => this.accept(socket))
    this.stopped = new Promise((done) => (this.resolveStopped = done))
  }

  /** Publishes the socket (endpoint.ts). Anything but "published" means this ptyd does not run. */
  async start(): Promise<Published> {
    const result = await publish(this.server, this.options.socket)
    if (result._tag === "published") {
      this.log(
        `ptyd ${this.daemonId} listening on ${this.options.socket}${result.replaced ? " (replaced a dead one)" : ""}`,
      )
    }
    return result
  }

  private accept(socket: Socket) {
    const connection: Connection = { socket, version: null }
    this.connections.add(connection)
    const hello = setTimeout(() => socket.destroy(), 5000)
    socket.on("error", () => {})
    socket.on("close", () => {
      clearTimeout(hello)
      this.connections.delete(connection)
      for (const terminal of this.terminals.values()) terminal.attached.delete(connection)
    })
    readLines(socket, (line) => {
      let request: PtydRequest
      try {
        request = decode(JSON.parse(line), StrictParse)
      } catch {
        socket.destroy()
        return
      }
      if (connection.version === null) {
        clearTimeout(hello)
        if (request._tag !== "Hello") return socket.destroy()
        const version = SPOKEN.find((v) => request.versions.includes(v))
        if (version === undefined) {
          const reason = `ptyd speaks protocol ${SPOKEN.join(", ")}; the client asked for ${request.versions.join(", ")}`
          this.send(connection, { _tag: "Refused", reason, versions: SPOKEN })
          socket.end()
          return
        }
        connection.version = version
        this.send(connection, { _tag: "Welcome", version, daemonId: this.daemonId, pid: process.pid })
        return
      }
      if (request._tag === "Hello") return socket.destroy()
      try {
        this.handle(connection, request)
      } catch (error) {
        this.send(connection, { _tag: "Failed", id: request.id, reason: String(error) })
      }
    })
  }

  private send(connection: Connection, message: PtydMessage) {
    // Resource budget: a client that does not read is cut off, not buffered for without end.
    if (connection.socket.writableLength > this.limits.maxQueuedBytes) {
      this.log("a client stopped reading its output; disconnected it")
      connection.socket.destroy()
      return
    }
    writeLine(connection.socket, connection.version === 1 ? toVersion1(message) : message)
  }

  private infoOf(terminal: Terminal): TerminalInfo {
    return { ...terminal.info, modes: terminal.screen.current() }
  }

  private handle(connection: Connection, request: Exclude<PtydRequest, { _tag: "Hello" }>) {
    const { id } = request
    const failed = (reason: string) => this.send(connection, { _tag: "Failed", id, reason })
    const ok = () => this.send(connection, { _tag: "Ok", id })
    if (request._tag === "List") {
      const terminals = [...this.terminals.values()].map((t) => this.infoOf(t))
      return this.send(connection, { _tag: "Listed", id, terminals })
    }
    if (request._tag === "Shutdown") {
      const running = [...this.terminals.values()].some((t) => t.info.state === "running")
      if (request.onlyIfIdle && running) return this.send(connection, { _tag: "Stopping", id, stopping: false })
      this.send(connection, { _tag: "Stopping", id, stopping: true })
      void this.stop()
      return
    }
    if (request._tag === "Open") {
      if (this.stopping) return failed("ptyd is stopping")
      if (this.terminals.has(request.terminalId)) return failed(`terminal ${request.terminalId} already exists`)
      const running = [...this.terminals.values()].filter((t) => t.info.state === "running").length
      if (running >= this.limits.maxTerminals) {
        return failed(`too many terminals: ${this.limits.maxTerminals} are running`)
      }
      const unready = cannotStart(request.file, request.cwd, request.env.PATH)
      if (unready !== null) return failed(`could not start ${request.file}: ${unready}`)
      let child: pty.IPty
      try {
        child = pty.spawn(request.file, [...request.args], {
          name: request.env.TERM ?? "xterm-256color",
          cols: request.cols,
          rows: request.rows,
          cwd: request.cwd,
          env: { ...request.env },
        })
      } catch (error) {
        // Reported once; ptyd never tries again by itself.
        return failed(`could not start ${request.file}: ${error instanceof Error ? error.message : String(error)}`)
      }
      const terminal: Terminal = {
        info: {
          terminalId: request.terminalId,
          pid: child.pid,
          file: request.file,
          cwd: request.cwd,
          cols: request.cols,
          rows: request.rows,
          state: "running",
          exitCode: null,
          signal: null,
          startedAt: new Date().toISOString(),
          end: 0,
        },
        pty: child,
        screen: new Screen(request.cols, request.rows, (reply) => {
          if (terminal.info.state === "running") terminal.pty.write(reply)
        }),
        output: new OutputBuffer(this.limits.bufferChars),
        attached: new Set(),
        exitedAt: null,
      }
      this.terminals.set(request.terminalId, terminal)
      child.onData((data) => {
        const offset = terminal.output.end
        terminal.output.append(data)
        terminal.screen.write(data)
        terminal.info = { ...terminal.info, end: terminal.output.end }
        for (const c of terminal.attached)
          this.send(c, { _tag: "Output", terminalId: terminal.info.terminalId, offset, data })
      })
      child.onExit(({ exitCode, signal }) => {
        const sig = signal === undefined || signal === 0 ? null : signal
        terminal.info = { ...terminal.info, state: "exited", exitCode: sig === null ? exitCode : null, signal: sig }
        terminal.exitedAt = Date.now()
        terminal.screen.stopAnswering()
        for (const c of terminal.attached) {
          this.send(c, {
            _tag: "Exited",
            terminalId: terminal.info.terminalId,
            exitCode: terminal.info.exitCode,
            signal: sig,
          })
        }
        this.log(`terminal ${terminal.info.terminalId} exited (${sig === null ? `code ${exitCode}` : `signal ${sig}`})`)
        this.trimExited()
      })
      this.log(`terminal ${request.terminalId} started: ${request.file} (pid ${child.pid})`)
      return this.send(connection, { _tag: "Opened", id, terminal: this.infoOf(terminal) })
    }
    const terminal = this.terminals.get(request.terminalId)
    if (terminal === undefined) return failed(`no terminal ${request.terminalId}`)
    switch (request._tag) {
      case "Attach": {
        const kept = terminal.output.since(request.from)
        terminal.attached.add(connection)
        return this.send(connection, { _tag: "Attached", id, terminal: this.infoOf(terminal), ...kept })
      }
      case "Detach":
        terminal.attached.delete(connection)
        return ok()
      case "Write":
        if (terminal.info.state !== "running") return failed(`terminal ${request.terminalId} has exited`)
        terminal.pty.write(request.data)
        return ok()
      case "Resize":
        if (terminal.info.state !== "running") return failed(`terminal ${request.terminalId} has exited`)
        terminal.pty.resize(request.cols, request.rows)
        terminal.screen.resize(request.cols, request.rows)
        terminal.info = { ...terminal.info, cols: request.cols, rows: request.rows }
        return ok()
      case "Signal":
        if (terminal.info.state !== "running") return failed(`terminal ${request.terminalId} has exited`)
        signalGroup(terminal, request.signal)
        return ok()
      case "Forget":
        if (terminal.info.state === "running") return failed(`terminal ${request.terminalId} is still running`)
        this.terminals.delete(request.terminalId)
        terminal.screen.dispose()
        return ok()
    }
  }

  /** Keeps the newest `maxExited` exited terminals. */
  private trimExited() {
    const exited = [...this.terminals.values()]
      .filter((t) => t.exitedAt !== null)
      .toSorted((a, b) => a.exitedAt! - b.exitedAt!)
    for (const old of exited.slice(0, Math.max(0, exited.length - this.limits.maxExited))) {
      this.terminals.delete(old.info.terminalId)
      old.screen.dispose()
    }
  }

  /** Hangs up every terminal (SIGKILL after 2 s), closes connections and stops. The socket path stays. */
  async stop(): Promise<void> {
    if (this.stopping) return this.stopped
    this.stopping = true
    this.log(`ptyd ${this.daemonId} stopping`)
    const running = () => [...this.terminals.values()].filter((t) => t.info.state === "running")
    for (const t of running()) signalGroup(t, "SIGHUP")
    const deadline = Date.now() + 2000
    while (running().length > 0 && Date.now() < deadline) await new Promise((done) => setTimeout(done, 50))
    for (const t of running()) signalGroup(t, "SIGKILL")
    await new Promise((done) => setTimeout(done, 50))
    for (const c of this.connections) c.socket.end()
    // Not deleted on purpose (endpoint.ts): the next ptyd proves this one dead and replaces it.
    await new Promise<void>((done) => this.server.close(() => done()))
    this.resolveStopped()
  }
}

/** The same message as version 1 had it: terminals without `modes`. */
const strip = (info: TerminalInfo): Omit<TerminalInfo, "modes"> => {
  const { modes, ...rest } = info
  void modes
  return rest
}

const toVersion1 = (message: PtydMessage): PtydMessageV1 => {
  switch (message._tag) {
    case "Opened":
    case "Attached":
      return { ...message, terminal: strip(message.terminal) }
    case "Listed":
      return { ...message, terminals: message.terminals.map(strip) }
    default:
      return message
  }
}

/** An executable file. */
const runnable = (candidate: string) => {
  try {
    accessSync(candidate, constants.X_OK)
    return statSync(candidate).isFile()
  } catch {
    return false
  }
}

/**
 * Why a program could not start, checked before starting it: on macOS node-pty reports a
 * missing program or folder only as a silent exit with code 1.
 */
const cannotStart = (file: string, cwd: string, path: string | undefined): string | null => {
  try {
    if (!statSync(cwd).isDirectory()) return `${cwd} is not a folder`
  } catch {
    return `the folder ${cwd} does not exist`
  }
  if (file.includes("/")) return runnable(isAbsolute(file) ? file : join(cwd, file)) ? null : `no program at ${file}`
  const found = (path ?? "").split(delimiter).some((dir) => dir !== "" && runnable(join(dir, file)))
  return found ? null : `${file} is not on the terminal's PATH`
}

/** The terminal's program leads its own process group, so its children get the signal too. */
const signalGroup = (terminal: Terminal, signal: PtySignal) => {
  try {
    process.kill(-terminal.info.pid, signal)
  } catch {
    try {
      terminal.pty.kill(signal)
    } catch {
      // Already gone.
    }
  }
}
