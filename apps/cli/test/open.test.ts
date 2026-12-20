/**
 * M7 plan 3.1: `pnpm c3code open` (src/main.ts) against a real server. A stand-in program takes the
 * browser's place. The launch page is tested in apps/server/test/m7-launch.test.ts.
 */
import { execFileSync, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { pause, plan, task, World } from "../../server/test/harness.ts"

const CLI = resolve(import.meta.dirname, "../src/main.ts")
let world: World | null = null
afterEach(async () => {
  await world?.cleanup()
  world = null
})

const start = async () => {
  const w = (world = new World({ plan: plan([task("api")]) }))
  // A stand-in for apps/web/dist.
  const webDir = join(w.dir, "web")
  mkdirSync(webDir)
  writeFileSync(join(webDir, "index.html"), "<!doctype html><title>C3Code</title>")
  await w.start({ webDir, exchange: false })
  return w
}

describe("M7 3.1: pnpm c3code open", () => {
  it("opens the launch address with the current credential, without printing it", async () => {
    const w = await start()
    const seen = join(w.dir, "browser-argv.json")
    const browser = join(w.dir, "browser.mjs")
    writeFileSync(
      browser,
      `#!${process.execPath}\nimport { writeFileSync } from "node:fs"\nwriteFileSync(${JSON.stringify(seen)}, JSON.stringify(process.argv.slice(2)))\n`,
      { mode: 0o700 },
    )
    const out = execFileSync(process.execPath, [CLI, "open", join(w.dir, "config.json")], {
      env: { ...process.env, C3CODE_BROWSER: browser },
      encoding: "utf8",
    })
    expect(out).not.toContain(w.launchCredential)
    let argv: Array<string> = []
    for (let i = 0; i < 200 && argv.length === 0; i++) {
      await pause(50)
      try {
        argv = JSON.parse(readFileSync(seen, "utf8")) as Array<string>
      } catch {}
    }
    expect(argv).toEqual([`http://127.0.0.1:${w.port}/auth/launch#${w.launchCredential}`])
    // What the launch page does with it: the credential, once, for the cookie.
    const credential = new URL(argv[0]!).hash.slice(1)
    const session = await fetch(w.url("/auth/session"), {
      method: "POST",
      headers: { authorization: `Bearer ${credential}`, origin: `http://127.0.0.1:${w.port}` },
    })
    expect(session.status).toBe(200)
  })

  it("opens at a team when one is named, and refuses other arguments", async () => {
    const w = await start()
    const seen = join(w.dir, "browser-argv.txt")
    const browser = join(w.dir, "browser.sh")
    writeFileSync(browser, `#!/bin/sh\nprintf %s "$1" > '${seen}'\n`, { mode: 0o700 })
    const open = (...args: ReadonlyArray<string>) =>
      spawnSync(process.execPath, [CLI, "open", join(w.dir, "config.json"), ...args], {
        env: { ...process.env, C3CODE_BROWSER: browser },
        encoding: "utf8",
      })
    for (const wrong of [["--team"], ["--other", "x"], ["--team", "a", "b"]]) expect(open(...wrong).status).toBe(1)
    expect(open("--team", "a b").status).toBe(0)
    let address = ""
    for (let i = 0; i < 200 && address === ""; i++) {
      await pause(50)
      if (existsSync(seen)) address = readFileSync(seen, "utf8")
    }
    expect(address).toBe(`http://127.0.0.1:${w.port}/auth/launch?team=a%20b#${w.launchCredential}`)
  })

  it("says so when the server is not running", async () => {
    const w = await start()
    await w.killServer()
    const result = spawnSync(process.execPath, [CLI, "open", join(w.dir, "config.json")], {
      env: { ...process.env, C3CODE_BROWSER: "/usr/bin/false" },
      encoding: "utf8",
    })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("is not running")
  })
})
