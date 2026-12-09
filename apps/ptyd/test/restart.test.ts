/**
 * O1: terminals outlive their clients. A client in its own process (standing in for the
 * server, which will use this same client) starts ptyd and an agent's terminal, then is
 * killed. ptyd and the agent keep running; a new client finds the same ptyd, attaches from
 * where the old one stopped, and the output has no gap.
 */
import { spawn } from "node:child_process"
import { mkdtempSync, rmSync, lstatSync } from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { ensurePtyd, PtydClient, PtydRefused } from "../src/client.ts"
import { probe, publish } from "../src/endpoint.ts"
import { alive, until } from "./helpers.ts"

const dirs: Array<string> = []
const daemons: Array<number> = []
afterEach(async () => {
  for (const pid of daemons.splice(0)) {
    try {
      process.kill(pid, "SIGTERM")
      await until(() => !alive(pid), 5000)
    } catch {
      // Already stopped.
    }
  }
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

const place = () => {
  const dir = mkdtempSync(join(tmpdir(), "ptyd-r-"))
  dirs.push(dir)
  return { dir, socket: join(dir, "ptyd.sock") }
}

const ticks = (text: string) => [...text.matchAll(/tick (\d+)/g)].map((m) => Number(m[1]))

describe("restarting the client", () => {
  it("leaves ptyd and the agent running, and the output continues without a gap", async () => {
    const { dir, socket } = place()
    const child = spawn(
      process.execPath,
      [join(import.meta.dirname, "fixtures", "client-run.ts"), socket, "agent-1", dir],
      {
        stdio: ["ignore", "pipe", "inherit"],
      },
    )
    let header: { started: boolean; daemonId: string; daemonPid: number; pid: number } | undefined
    let text = ""
    let end = 0
    let pending = ""
    child.stdout.setEncoding("utf8")
    child.stdout.on("data", (chunk: string) => {
      pending += chunk
      let newline = pending.indexOf("\n")
      while (newline !== -1) {
        const message = JSON.parse(pending.slice(0, newline)) as Record<string, unknown>
        pending = pending.slice(newline + 1)
        if ("daemonId" in message) header = message as typeof header
        else if (message.offset === end) {
          text += message.data as string
          end += (message.data as string).length
        }
        newline = pending.indexOf("\n")
      }
    })
    await until(() => header !== undefined && ticks(text).length >= 5, 20_000, "the first client's output")
    daemons.push(header!.daemonPid)
    expect(header!.started).toBe(true)
    // The "server" dies without a word.
    child.kill("SIGKILL")
    await new Promise((done) => child.once("exit", done))
    const seenBefore = { text, end }
    await new Promise((done) => setTimeout(done, 500))
    expect(alive(header!.daemonPid)).toBe(true)
    expect(alive(header!.pid)).toBe(true)

    const again = await ensurePtyd({ socket })
    expect(again.started).toBe(false)
    expect(again.client.daemonId).toBe(header!.daemonId)
    const [terminal] = await again.client.list()
    expect(terminal).toMatchObject({ terminalId: "agent-1", state: "running", pid: header!.pid })
    const missed = await again.client.attach("agent-1", seenBefore.end)
    expect(missed).toMatchObject({ start: seenBefore.end, truncated: false })
    const all = ticks(seenBefore.text + missed.data)
    expect(all.length).toBeGreaterThan(ticks(seenBefore.text).length)
    expect(all).toEqual(all.map((_, i) => i))
    again.client.close()
  })
})

describe("starting ptyd", () => {
  it("starts one ptyd for many clients", async () => {
    const { socket } = place()
    const [a, b] = await Promise.all([ensurePtyd({ socket }), ensurePtyd({ socket })])
    daemons.push(a.client.daemonPid, b.client.daemonPid)
    expect(a.client.daemonId).toBe(b.client.daemonId)
    const c = await ensurePtyd({ socket })
    expect([c.started, c.client.daemonId]).toEqual([false, a.client.daemonId])
    for (const x of [a, b, c]) x.client.close()
  })

  it("leaves alone a ptyd that speaks no version in common, and says so", async () => {
    const { socket } = place()
    const old = createServer((s) => {
      s.on("data", () => {
        s.write(`${JSON.stringify({ _tag: "Refused", reason: "ptyd speaks protocol 0", versions: [0] })}\n`)
        s.end()
      })
    })
    await publish(old, socket)
    const before = lstatSync(socket).ino
    await expect(ensurePtyd({ socket })).rejects.toBeInstanceOf(PtydRefused)
    await expect(PtydClient.connect(socket)).rejects.toThrow(/protocol 0/)
    expect(lstatSync(socket).ino).toBe(before)
    expect(await probe(socket)).toBe("alive")
    await new Promise((done) => old.close(done))
  })
})
