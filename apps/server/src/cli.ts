/**
 * `pnpm c3code open <config.json>` (M7 plan 3.1): opens the interface of a running server
 * in the system browser.
 *
 * It reads the launch credential from the server's data directory (a file only this user
 * can read) and opens http://127.0.0.1:<port>/auth/launch#<credential>. The part after `#`
 * is never sent to the server. The credential is never printed. Only 127.0.0.1 is used:
 * `localhost` would get a separate cookie.
 *
 * The browser command is `open` on macOS and `xdg-open` elsewhere. C3CODE_BROWSER names
 * another program (tests use it); it gets the address as its only argument.
 */
import { spawn } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { LAUNCH_CREDENTIAL_FILE } from "./security/files.ts"
import { LAUNCH_PATH } from "./security/Security.ts"

const fail = (message: string): never => {
  console.error(message)
  process.exit(1)
}

const [command, configPath] = process.argv.slice(2)
if (command !== "open" || configPath === undefined) fail("usage: pnpm c3code open <config.json>")

const config = JSON.parse(readFileSync(configPath!, "utf8")) as { readonly port: number; readonly dataDir: string }
const base = `http://127.0.0.1:${config.port}`

// The launch page needs no session, so it tells whether this server is running.
const running = await fetch(`${base}${LAUNCH_PATH}`).then(
  (response) => response.ok,
  () => false,
)
if (!running) fail(`C3Code is not running at ${base}. Start the server first.`)

const file = join(config.dataDir, LAUNCH_CREDENTIAL_FILE)
if (!existsSync(file)) fail(`no launch credential in ${config.dataDir}`)
const credential = readFileSync(file, "utf8").trim()

const browser = process.env.C3CODE_BROWSER ?? (process.platform === "darwin" ? "open" : "xdg-open")
const child = spawn(browser, [`${base}${LAUNCH_PATH}#${credential}`], { stdio: "ignore", detached: true })
child.on("error", () => fail(`could not start ${browser}`))
child.unref()
console.log(`Opening C3Code at ${base}/`)
