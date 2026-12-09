/**
 * O1: the server's TerminalHost (infra/ptyd/host.ts) starts ptyd if none runs, reuses the
 * one that does, and a terminal opened through one server connection is still there for
 * the next one, as after a server restart.
 */
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as Effect from "effect/Effect"
import { afterEach, describe, expect, it } from "vitest"
import { TerminalHost } from "../src/app/ports.ts"
import { terminalHost } from "../src/infra/ptyd/host.ts"

const dirs: Array<string> = []
const daemons: Array<number> = []
afterEach(async () => {
  for (const pid of daemons.splice(0)) {
    try {
      process.kill(pid, "SIGTERM")
    } catch {
      // Already stopped.
    }
  }
  await new Promise((done) => setTimeout(done, 300))
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

const host = (socket: string) => Effect.runPromise(Effect.provide(TerminalHost, terminalHost({ socket })))

describe("the server's terminal host", () => {
  it("starts ptyd once, and a terminal outlives the connection that opened it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "host-"))
    dirs.push(dir)
    const terminals = await host(join(dir, "ptyd.sock"))
    const first = await terminals.connect()
    daemons.push((first as unknown as { daemonPid: number }).daemonPid)
    const env = { PATH: process.env.PATH ?? "/usr/bin:/bin", TERM: "xterm-256color" }
    const info = await first.open({
      terminalId: "launch-1",
      file: "/bin/cat",
      args: [],
      cwd: dir,
      env,
      cols: 80,
      rows: 24,
    })
    await first.write("launch-1", "still here\r")
    first.close()

    const second = await terminals.connect()
    expect(second.daemonId).toBe(first.daemonId)
    const [listed] = await second.list()
    expect(listed).toMatchObject({ terminalId: "launch-1", pid: info.pid, state: "running" })
    const deadline = Date.now() + 5000
    let kept = ""
    while (!kept.includes("still here") && Date.now() < deadline) {
      kept = (await second.attach("launch-1")).data
      await new Promise((done) => setTimeout(done, 50))
    }
    expect(kept).toContain("still here")
    await second.signal("launch-1", "SIGKILL")
    second.close()
  })

  it("refuses a socket path too long to bind, and says how to fix it", async () => {
    const terminals = await host(join(tmpdir(), "x".repeat(120), "ptyd.sock"))
    await expect(terminals.connect()).rejects.toThrow(/set ptydSocket in the server's config/)
  })
})
