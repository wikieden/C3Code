/**
 * O1: who may own ptyd's socket path (endpoint.ts, after Orca's rules). A live owner is
 * never replaced; only one proven dead is; "can't tell" changes nothing; nothing that is
 * not a socket is touched; stopping never deletes the path.
 */
import { chmodSync, existsSync, lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer, type Server } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { probe, publish } from "../src/endpoint.ts"

const servers: Array<Server> = []
const dirs: Array<string> = []
afterEach(async () => {
  for (const s of servers.splice(0)) await new Promise((done) => s.close(() => done(null)))
  for (const d of dirs.splice(0)) {
    chmodSync(d, 0o700)
    rmSync(d, { recursive: true, force: true })
  }
})

const place = () => {
  const dir = mkdtempSync(join(tmpdir(), "ep-"))
  dirs.push(dir)
  return join(dir, "run", "ptyd.sock")
}
const server = () => {
  const s = createServer((c) => c.end())
  servers.push(s)
  return s
}
const close = (s: Server) => new Promise((done) => s.close(() => done(null)))

describe("publishing ptyd's socket", () => {
  it("takes a free path, in a folder only the user can open", async () => {
    const path = place()
    expect(await publish(server(), path)).toEqual({ _tag: "published", replaced: false })
    expect(await probe(path)).toBe("alive")
    expect(lstatSync(join(path, "..")).mode & 0o777).toBe(0o700)
    expect(lstatSync(path).mode & 0o777).toBe(0o600)
  })

  it("never replaces a live owner", async () => {
    const path = place()
    await publish(server(), path)
    const before = lstatSync(path).ino
    expect(await publish(server(), path)).toEqual({ _tag: "taken" })
    expect(lstatSync(path).ino).toBe(before)
    expect(await probe(path)).toBe("alive")
  })

  it("replaces an owner proven dead, and leaves the path behind when it stops", async () => {
    const path = place()
    const first = server()
    await publish(first, path)
    await close(first)
    // Stopping does not delete the path (no cleanup on close).
    expect(existsSync(path)).toBe(true)
    expect(await probe(path)).toBe("dead")
    expect(await publish(server(), path)).toEqual({ _tag: "published", replaced: true })
    expect(await probe(path)).toBe("alive")
  })

  it("leaves a path that is not a socket alone", async () => {
    const path = place()
    await publish(server(), join(path, "..", "other.sock"))
    writeFileSync(path, "the user's file")
    const result = await publish(server(), path)
    expect(result._tag).toBe("unknown")
    expect(readFileSync(path, "utf8")).toBe("the user's file")
  })

  it("treats a permission error as can't-tell, not dead, and changes nothing", async () => {
    const path = place()
    const owner = server()
    await publish(owner, path)
    await close(owner)
    const before = lstatSync(path).ino
    // The folder can no longer be searched: connecting fails with a permission error.
    const dir = join(path, "..")
    chmodSync(dir, 0o600)
    expect(await probe(path)).toBe("unknown")
    chmodSync(dir, 0o700)
    expect(lstatSync(path).ino).toBe(before)
  })

  it("leaves no private name behind when it does not publish", async () => {
    const path = place()
    await publish(server(), path)
    await publish(server(), path)
    const { readdirSync } = await import("node:fs")
    expect(readdirSync(join(path, "..")).filter((n) => n.startsWith(".p"))).toEqual([])
  })
})
