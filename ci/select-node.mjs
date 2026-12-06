/**
 * Switches a CI checkout of the v0.1 workspace to one of the tested Node versions before installing.
 * Usage: node ci/select-node.mjs 26.13.1|24.22.3
 *
 * pnpm locks Node itself, so each version needs its own lockfile to keep
 * `--frozen-lockfile`. This stops if the two lockfiles differ in anything but Node.
 * For 24.22.3 it edits package.json and pnpm-lock.yaml, so use it only in CI or a copy.
 */
import { copyFileSync, readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

const MAIN = "26.13.1"
const COMPAT = "24.22.3"
const path = (name) => fileURLToPath(new URL(`../${name}`, import.meta.url))
const read = (name) => readFileSync(path(name), "utf8").replaceAll("\r\n", "\n")
const fail = (message) => {
  console.error(message)
  process.exit(1)
}

/** The lockfile without Node's own download entry and version. */
const withoutNode = (name, version) => {
  const text = read(name)
  const entry = new RegExp(`\n  node@runtime:${version.replaceAll(".", "\\.")}:\n(?: {4}.*\n)+`, "g")
  if (text.match(entry)?.length !== 1) fail(`${name}: expected one Node ${version} entry`)
  return text.replace(entry, "\n").replaceAll(`runtime:${version}`, "runtime:NODE")
}

const wanted = process.argv[2]
if (wanted !== MAIN && wanted !== COMPAT) fail(`usage: select-node.mjs ${MAIN}|${COMPAT}`)

if (withoutNode("pnpm-lock.yaml", MAIN) !== withoutNode("ci/pnpm-lock.node24.yaml", COMPAT)) {
  fail("The Node 24 lockfile differs from pnpm-lock.yaml in more than Node. Regenerate it.")
}

if (wanted === COMPAT) {
  const manifest = read("package.json")
  const pin = `"version": "${MAIN}"`
  if (manifest.split(pin).length !== 2) fail(`package.json: expected exactly one ${pin}`)
  writeFileSync(path("package.json"), manifest.replace(pin, `"version": "${COMPAT}"`))
  copyFileSync(path("ci/pnpm-lock.node24.yaml"), path("pnpm-lock.yaml"))
}
console.log(`Selected Node ${wanted}; the lockfiles differ only in Node.`)
