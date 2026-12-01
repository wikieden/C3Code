/** Prints the versions actually in use, for the M0 record. */
import { readFileSync } from "node:fs"
import * as NodeSqlite from "node:sqlite"

// Read the installed file directly: some packages do not export ./package.json.
const version = (pkg: string, from = ".") =>
  (JSON.parse(readFileSync(`${from}/node_modules/${pkg}/package.json`, "utf8")) as { version: string }).version
const db = new NodeSqlite.DatabaseSync(":memory:")
const sqlite = (db.prepare("SELECT sqlite_version() AS v").get() as { v: string }).v
db.close()

const rows: Array<[string, string]> = [
  ["node", process.version],
  ["node:sqlite (SQLite)", sqlite],
  ["pnpm", process.env.npm_config_user_agent?.match(/pnpm\/(\S+)/)?.[1] ?? "unknown"],
  ["effect", version("effect", "packages/contracts")],
  ["@effect/platform-node", version("@effect/platform-node", "apps/server")],
  ["@effect/vitest", version("@effect/vitest", "apps/server")],
  ["@effect/atom-react", version("@effect/atom-react", "apps/web")],
  ["@effect/tsgo", version("@effect/tsgo")],
  ["typescript", version("typescript")],
  ["oxlint", version("oxlint")],
  ["oxfmt", version("oxfmt")],
  ["vite", version("vite", "apps/web")],
  ["vitest", version("vitest", "apps/server")],
  ["@vitejs/plugin-react", version("@vitejs/plugin-react", "apps/web")],
  ["react", version("react", "apps/web")],
  ["react-dom", version("react-dom", "apps/web")],
  ["tsdown", version("tsdown", "apps/server")],
  ["@types/node", version("@types/node")],
]
for (const [name, v] of rows) console.log(`${name.padEnd(24)} ${v}`)
const expected = process.env.M0_EXPECT_NODE ?? "v26.13.1"
if (process.version !== expected) {
  console.error(`expected Node ${expected}, got ${process.version}`)
  process.exit(1)
}
