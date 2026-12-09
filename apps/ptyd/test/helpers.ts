/** Shared pieces of the ptyd tests: a ptyd in its own process, terminals, waiting for output. */
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ensurePtyd, type PtydClient } from "../src/client.ts"

export const FAKE_AGENT = join(import.meta.dirname, "fixtures", "fake-agent.mjs")

export const baseEnv = (extra: Record<string, string> = {}): Record<string, string> => ({
  PATH: process.env.PATH ?? "/usr/bin:/bin",
  HOME: process.env.HOME ?? "/",
  TERM: "xterm-256color",
  LANG: "en_US.UTF-8",
  ...extra,
})

export interface Started {
  readonly dir: string
  readonly socket: string
  readonly client: PtydClient
  readonly cleanup: () => Promise<void>
}

/** A new ptyd on a fresh socket, started detached as the server would start it. */
export const startPtyd = async (args: ReadonlyArray<string> = []): Promise<Started> => {
  const dir = mkdtempSync(join(tmpdir(), "ptyd-"))
  const socket = join(dir, "ptyd.sock")
  const { client } = await ensurePtyd({ socket, args })
  const cleanup = async () => {
    const pid = client.daemonPid
    try {
      const c = await import("../src/client.ts").then((m) => m.PtydClient.connect(socket, 1000))
      await c.shutdown(false)
    } catch {
      // Already stopped.
    }
    await until(() => !alive(pid), 5000).catch(() => process.kill(pid, "SIGKILL"))
    rmSync(dir, { recursive: true, force: true })
  }
  return { dir, socket, client, cleanup }
}

export const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

export const until = async (check: () => boolean, timeoutMs = 10_000, what = "a condition") => {
  const deadline = Date.now() + timeoutMs
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise((done) => setTimeout(done, 20))
  }
}

/** Everything a terminal prints from now on, as the client sees it. */
export const collect = (client: PtydClient, terminalId: string) => {
  const seen = { text: "", end: 0 }
  client.onOutput((id, offset, data) => {
    if (id !== terminalId) return
    seen.text += data
    seen.end = offset + data.length
  })
  return seen
}

/** Resident memory of a process in kilobytes. */
export const rss = (pid: number) =>
  Number(execFileSync("ps", ["-o", "rss=", "-p", String(pid)], { encoding: "utf8" }).trim())
