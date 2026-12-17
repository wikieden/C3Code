/**
 * O1: ptyd in its own process, with /bin/sh and a fake agent: open, write, resize, signal,
 * exit, forget, versions, and the resource budget (terminal cap, exited terminals kept,
 * a program that fails to start is not started again).
 */
import { connect } from "node:net"
import { afterEach, describe, expect, it } from "vitest"
import { STATUS_REPORTS } from "../src/screen.ts"
import { join } from "node:path"
import * as Schema from "effect/Schema"
import { PTYD_PREVIOUS_VERSIONS, PTYD_PROTOCOL_VERSION, ptydMessageSchema, StrictParse } from "@c3code/contracts"
import { PtydFailed, type PtydClient } from "../src/client.ts"
import { baseEnv, collect, FAKE_AGENT, type Started, startPtyd, until } from "./helpers.ts"

let started: Started | undefined
afterEach(async () => {
  await started?.cleanup()
  started = undefined
})

const sh = (client: PtydClient, terminalId: string, cwd: string) =>
  client.open({ terminalId, file: "/bin/sh", args: [], cwd, env: baseEnv({ PS1: "$ " }), cols: 80, rows: 24 })

describe("terminals in ptyd", () => {
  it("runs a shell: input, output, size, and exit, seen by an attached client", async () => {
    started = await startPtyd()
    const { client, dir } = started
    const info = await sh(client, "t1", dir)
    expect(info).toMatchObject({ terminalId: "t1", state: "running", cols: 80, rows: 24 })
    await client.attach("t1")
    const seen = collect(client, "t1")
    await client.write("t1", "echo hello-$((40+2))\r")
    await until(() => seen.text.includes("hello-42"), 10_000, "the echo")
    await client.resize("t1", 120, 40)
    await client.write("t1", "stty size\r")
    await until(() => seen.text.includes("40 120"), 10_000, "the new size")
    const exited = new Promise<[number | null, number | null]>((done) =>
      client.onExit((id, code, signal) => id === "t1" && done([code, signal])),
    )
    await client.write("t1", "exit 7\r")
    expect(await exited).toEqual([7, null])
    const [listed] = await client.list()
    expect(listed).toMatchObject({ terminalId: "t1", state: "exited", exitCode: 7 })
    await expect(client.write("t1", "x")).rejects.toBeInstanceOf(PtydFailed)
    // Kept for reading until forgotten.
    expect((await client.attach("t1")).data).toContain("hello-42")
    await client.forget("t1")
    expect(await client.list()).toEqual([])
  })

  it("signals the whole process group, so the program's children stop too", async () => {
    started = await startPtyd()
    const { client, dir } = started
    await client.open({
      terminalId: "t2",
      file: "/bin/sh",
      args: ["-c", "sleep 300 & echo child=$!; wait"],
      cwd: dir,
      env: baseEnv(),
      cols: 80,
      rows: 24,
    })
    const seen = collect(client, "t2")
    seen.text = (await client.attach("t2")).data
    await until(() => /child=\d+/.test(seen.text), 10_000, "the child's pid")
    const child = Number(/child=(\d+)/.exec(seen.text)![1])
    const exited = new Promise((done) => client.onExit((id) => id === "t2" && done(null)))
    await client.signal("t2", "SIGHUP")
    await exited
    const { alive } = await import("./helpers.ts")
    await until(() => !alive(child), 5000, "the child to stop")
  })

  it("refuses a terminal name in use, a missing terminal, and running ones past the cap", async () => {
    started = await startPtyd(["--max-terminals", "2"])
    const { client, dir } = started
    await sh(client, "a", dir)
    await expect(sh(client, "a", dir)).rejects.toThrow(/already exists/)
    await sh(client, "b", dir)
    await expect(sh(client, "c", dir)).rejects.toThrow(/too many terminals: 2/)
    await expect(client.write("nope", "x")).rejects.toThrow(/no terminal nope/)
    await expect(client.forget("a")).rejects.toThrow(/still running/)
    // Once one has exited, another may start.
    const exited = new Promise((done) => client.onExit((id) => id === "a" && done(null)))
    await client.attach("a")
    await client.write("a", "exit\r")
    await exited
    await sh(client, "c", dir)
  })

  it("reports a program that cannot start, says why, and never starts it again", async () => {
    started = await startPtyd()
    const { client, dir } = started
    const open = (terminalId: string, file: string, cwd: string) =>
      client.open({ terminalId, file, args: [], cwd, env: baseEnv(), cols: 80, rows: 24 })
    await expect(open("p", "/no/such/program", dir)).rejects.toThrow(/could not start \/no\/such\/program: no program/)
    await expect(open("q", "no-such-command-c3", dir)).rejects.toThrow(/not on the terminal's PATH/)
    await expect(open("r", "/bin/sh", "/no/such/dir")).rejects.toThrow(/folder \/no\/such\/dir does not exist/)
    await new Promise((done) => setTimeout(done, 300))
    expect(await client.list()).toEqual([])
  })

  it("keeps only the newest exited terminals", async () => {
    started = await startPtyd()
    const { client, dir } = started
    for (let i = 0; i < 18; i++) {
      await client.open({
        terminalId: `e${i}`,
        file: "/bin/sh",
        args: ["-c", "exit 0"],
        cwd: dir,
        env: baseEnv(),
        cols: 80,
        rows: 24,
      })
      const id = `e${i}`
      await new Promise<void>((done) => {
        const check = async () => {
          const t = (await client.list()).find((x) => x.terminalId === id)
          if (t === undefined || t.state === "exited") done()
          else setTimeout(check, 20)
        }
        void check()
      })
    }
    const kept = (await client.list()).map((t) => t.terminalId)
    expect(kept).toHaveLength(16)
    expect(kept).not.toContain("e0")
    expect(kept).toContain("e17")
  })

  it("sends output to every attached client, and stops after Detach", async () => {
    started = await startPtyd()
    const { client, dir, socket } = started
    await client.open({
      terminalId: "f",
      file: process.execPath,
      args: [FAKE_AGENT],
      cwd: dir,
      env: baseEnv({ TICK_MS: "20" }),
      cols: 80,
      rows: 24,
    })
    const { PtydClient } = await import("../src/client.ts")
    const other = await PtydClient.connect(socket)
    await client.attach("f")
    await other.attach("f")
    const one = collect(client, "f")
    const two = collect(other, "f")
    await until(() => one.text.includes("tick 3") && two.text.includes("tick 3"), 10_000, "both clients")
    await other.detach("f")
    const frozen = two.text.length
    await until(() => one.text.includes("tick 10"), 10_000, "more ticks")
    expect(two.text.length).toBe(frozen)
    other.close()
  })
})

describe("protocol versions", () => {
  it("refuses a client with no version in common, says which it speaks, and stays up", async () => {
    started = await startPtyd()
    const answer = await new Promise<string>((done) => {
      const s = connect(started!.socket)
      let text = ""
      s.on("data", (d) => (text += d.toString()))
      s.on("close", () => done(text))
      s.on("connect", () => s.write(`${JSON.stringify({ _tag: "Hello", versions: [999] })}\n`))
    })
    expect(JSON.parse(answer)).toMatchObject({
      _tag: "Refused",
      versions: [PTYD_PROTOCOL_VERSION, ...PTYD_PREVIOUS_VERSIONS],
    })
    expect(await started.client.list()).toEqual([])
  })

  it("closes a connection that sends something it cannot read, and keeps the others", async () => {
    started = await startPtyd()
    await new Promise<void>((done) => {
      const s = connect(started!.socket)
      s.on("close", () => done())
      s.on("connect", () => s.write("not json\n"))
    })
    expect(await started.client.list()).toEqual([])
  })
})

const ASKER = join(import.meta.dirname, "fixtures", "asker.mjs")

/** Lines sent and received on a raw connection, for speaking an older version. */
const raw = (socket: string) => {
  const s = connect(socket)
  const lines: Array<unknown> = []
  let buffer = ""
  s.on("data", (d) => {
    buffer += d.toString()
    for (let i = buffer.indexOf("\n"); i >= 0; i = buffer.indexOf("\n")) {
      lines.push(JSON.parse(buffer.slice(0, i)))
      buffer = buffer.slice(i + 1)
    }
  })
  return { lines, send: (message: unknown) => s.write(`${JSON.stringify(message)}\n`), close: () => s.end() }
}

describe("O3: ptyd answers for the terminal and keeps its modes", () => {
  it("answers a program's questions once, with no client watching, and reports the modes it set", async () => {
    started = await startPtyd()
    const { client, dir } = started
    await client.open({
      terminalId: "ask",
      file: process.execPath,
      args: [ASKER],
      cwd: dir,
      env: baseEnv(),
      cols: 80,
      rows: 24,
    })
    // Nobody is attached while it asks.
    let kept = ""
    await until(
      () => {
        void client.attach("ask").then((a) => (kept = a.data))
        return kept.includes("answers=")
      },
      10_000,
      "the answers",
    )
    const answers = JSON.parse(/answers=(".*?")\r/.exec(kept)![1]!) as string
    // One answer to each question, from ptyd: which status reports are read (O4), what kind
    // of terminal, and the cursor at row 3, column 5.
    expect(answers).toBe(STATUS_REPORTS + "\x1b[?1;2c\x1b[3;5R")
    const [info] = await client.list()
    expect(info!.modes).toEqual({
      privateModes: { "1049": true, "2004": true, "1006": true, "1000": false },
      keypad: true,
    })
    await client.write("ask", "q")
  })

  it("speaks version 1 as released: the same messages without modes", async () => {
    started = await startPtyd()
    const { client, dir } = started
    await sh(client, "old", dir)
    const v1 = raw(started.socket)
    v1.send({ _tag: "Hello", versions: [1] })
    await until(() => v1.lines.length === 1, 5000, "Welcome")
    expect(v1.lines[0]).toMatchObject({ _tag: "Welcome", version: 1 })
    v1.send({ _tag: "List", id: 0 })
    v1.send({ _tag: "Attach", id: 1, terminalId: "old", from: null })
    await until(() => v1.lines.length >= 3, 5000, "the answers")
    const decode = Schema.decodeUnknownSync(ptydMessageSchema(1))
    for (const line of v1.lines.slice(1, 3)) expect(() => decode(line, StrictParse)).not.toThrow()
    expect(JSON.stringify(v1.lines)).not.toContain("modes")
    v1.close()
  })
})
