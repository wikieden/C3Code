/**
 * Makes sure the Electron binary is there. The workspace keeps `ignoreScripts`, so Electron's
 * own install script (allowed in pnpm-workspace.yaml, the user's OK of 2026-12-08) is run here,
 * on purpose. It downloads the release for this Mac and checks it against the SHA-256 sums in
 * the electron package. The download cache stays in node_modules, not in ~/Library/Caches.
 */
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join, resolve } from "node:path"

const electronDir = dirname(createRequire(import.meta.url).resolve("electron/package.json"))
const { version } = JSON.parse(readFileSync(join(electronDir, "package.json"), "utf8")) as { version: string }
const installed = join(electronDir, "dist", "version")

if (existsSync(installed) && readFileSync(installed, "utf8").trim().replace(/^v/, "") === version) {
  console.log(`Electron ${version}: already downloaded.`)
} else {
  console.log(`Electron ${version}: downloading and checking it...`)
  execFileSync(process.execPath, [join(electronDir, "install.js")], {
    stdio: "inherit",
    env: { ...process.env, electron_config_cache: resolve(import.meta.dirname, "../node_modules/.cache/electron") },
  })
}
