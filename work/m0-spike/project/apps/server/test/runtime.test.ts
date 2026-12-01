import * as NodeSqlite from "node:sqlite"
import { expect, it } from "vitest"

it("runs on the pinned Node version", () => {
  expect(process.version).toBe(process.env.M0_EXPECT_NODE ?? "v26.13.1")
})

it("has node:sqlite with the backup API", () => {
  expect(typeof NodeSqlite.DatabaseSync).toBe("function")
  expect(typeof NodeSqlite.backup).toBe("function")
})
