/**
 * Builds the unsigned desktop app, out/C3Code.app, for this Mac (the user's decision: unsigned,
 * as a start; a signed, notarized .dmg needs their Apple Developer ID). It is Electron's own
 * app, renamed, with C3Code's main process (dist/main.mjs) in Contents/Resources/app and the
 * path of this checkout in desktop.json: the server is run from the checkout, not shipped
 * inside the app (M8 §6 item 5). Then the bundle is signed ad hoc, as Electron's is, because
 * macOS on Apple silicon runs only signed code.
 *
 *   corepack pnpm --filter @c3code/desktop package
 */
import { execFileSync } from "node:child_process"
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"

const APP_DIR = resolve(import.meta.dirname, "..")
const ROOT = resolve(APP_DIR, "../..")
const ELECTRON_APP = join(APP_DIR, "node_modules/electron/dist/Electron.app")
const OUT = join(APP_DIR, "out", "C3Code.app")
export const BUNDLE_ID = "local.c3code.desktop"
export const VERSION = "0.1.0"

const run = (command: string, args: ReadonlyArray<string>) => execFileSync(command, args, { stdio: "inherit" })
const plist = (key: string, value: string) =>
  run("/usr/bin/plutil", ["-replace", key, "-string", value, join(OUT, "Contents/Info.plist")])

if (!existsSync(ELECTRON_APP)) throw new Error("Electron is not downloaded: pnpm --filter @c3code/desktop electron")
if (!existsSync(join(APP_DIR, "dist/main.mjs"))) throw new Error("build first: pnpm --filter @c3code/desktop build")

rmSync(join(APP_DIR, "out"), { recursive: true, force: true })
mkdirSync(join(APP_DIR, "out"))
// ditto keeps the bundle's links, modes and extended attributes.
run("/usr/bin/ditto", [ELECTRON_APP, OUT])

plist("CFBundleName", "C3Code")
plist("CFBundleDisplayName", "C3Code")
plist("CFBundleIdentifier", BUNDLE_ID)
plist("CFBundleShortVersionString", VERSION)
plist("CFBundleVersion", VERSION)

// Electron's own default app goes, and with it the integrity entry that names it.
const resources = join(OUT, "Contents/Resources")
rmSync(join(resources, "default_app.asar"), { force: true })
run("/usr/bin/plutil", ["-remove", "ElectronAsarIntegrity", join(OUT, "Contents/Info.plist")])
const app = join(resources, "app")
mkdirSync(app)
copyFileSync(join(APP_DIR, "dist/main.mjs"), join(app, "main.mjs"))
writeFileSync(
  join(app, "package.json"),
  `${JSON.stringify({ name: "c3code-desktop", productName: "C3Code", version: VERSION, type: "module", main: "main.mjs" }, null, 2)}\n`,
)
writeFileSync(join(app, "desktop.json"), `${JSON.stringify({ root: ROOT }, null, 2)}\n`)

run("/usr/bin/codesign", ["--force", "--deep", "--sign", "-", OUT])
run("/usr/bin/codesign", ["--verify", "--deep", "--strict", OUT])
console.log(`Built ${OUT}`)
console.log(`It runs C3Code from ${ROOT}. Open it with: open "${OUT}"`)
