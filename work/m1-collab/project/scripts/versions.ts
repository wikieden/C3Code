/** Prints the versions in use and stops if Node is not the pinned version. */
import { readFileSync } from "node:fs"

const version = (pkg: string) =>
  (JSON.parse(readFileSync(`node_modules/${pkg}/package.json`, "utf8")) as { version: string }).version

console.log(`node ${process.version}`)
for (const pkg of ["effect", "@effect/platform-node", "@effect/vitest", "@effect/tsgo", "typescript", "vitest"]) {
  console.log(`${pkg} ${version(pkg)}`)
}
const expected = process.env.M1_EXPECT_NODE ?? "v26.13.1"
if (process.version !== expected) {
  console.error(`expected Node ${expected}, got ${process.version}`)
  process.exit(1)
}
