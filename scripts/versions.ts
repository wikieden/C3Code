/** Prints the versions in use and stops if Node is not the pinned version. */
import { readFileSync } from "node:fs"

const version = (pkg: string, from = ".") =>
  (JSON.parse(readFileSync(`${from}/node_modules/${pkg}/package.json`, "utf8")) as { version: string }).version

console.log(`node ${process.version}`)
for (const pkg of ["@effect/tsgo", "typescript", "oxlint", "oxfmt"]) console.log(`${pkg} ${version(pkg)}`)
for (const pkg of [
  "effect",
  "@effect/platform-node",
  "@effect/sql-sqlite-node",
  "@effect/vitest",
  "vitest",
  "tsdown",
  "@anthropic-ai/claude-agent-sdk",
  "@agentclientprotocol/sdk",
]) {
  console.log(`${pkg} ${version(pkg, "apps/server")}`)
}
console.log(`electron ${version("electron", "apps/desktop")}`)
console.log(`node-pty ${version("node-pty", "apps/ptyd")}`)
const expected = process.env.C3_EXPECT_NODE ?? "v26.13.1"
if (process.version !== expected) {
  console.error(`expected Node ${expected}, got ${process.version}`)
  process.exit(1)
}
