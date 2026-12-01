import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import { spawn } from "node:child_process"
import { existsSync } from "node:fs"
import { fileURLToPath } from "node:url"
import * as NodeSqlite from "node:sqlite"
import * as NoteStore from "../src/NoteStore.ts"
import { counts, storeLayer, tempDb } from "./helpers.ts"

const writer = fileURLToPath(new URL("./fixtures/crash-writer.ts", import.meta.url))

/** Runs the writer until `stop(lines)` is true, then kills it with SIGKILL. */
const runAndKill = (dbPath: string, mode: string, stop: (lines: ReadonlyArray<string>) => boolean) =>
  new Promise<{ lines: ReadonlyArray<string>; signal: NodeJS.Signals | null; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [writer, dbPath, mode], { stdio: ["ignore", "pipe", "pipe"] })
    const lines: Array<string> = []
    let stderr = ""
    let buffer = ""
    child.stdout.on("data", (chunk: Buffer) => {
      buffer += chunk.toString()
      const parts = buffer.split("\n")
      buffer = parts.pop() ?? ""
      lines.push(...parts)
      if (stop(lines) && child.exitCode === null) child.kill("SIGKILL")
    })
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()))
    child.on("error", reject)
    child.on("exit", (_code, signal) => resolve({ lines, signal, stderr }))
    setTimeout(() => child.kill("SIGKILL"), 20_000)
  })

const integrity = (dbPath: string) => {
  const db = new NodeSqlite.DatabaseSync(dbPath)
  try {
    return (db.prepare("PRAGMA integrity_check").get() as { integrity_check: string }).integrity_check
  } finally {
    db.close()
  }
}

describe("crash recovery", () => {
  it.live(
    "keeps every reported commit and no partial rows after SIGKILL during writes",
    () =>
      Effect.gen(function* () {
        const dbPath = tempDb()
        for (let round = 1; round <= 3; round++) {
          const before = round === 1 ? 0 : (yield* counts.pipe(Effect.provide(storeLayer(dbPath)))).maxSeq
          const run = yield* Effect.promise(() =>
            runAndKill(dbPath, "loop", (lines) => lines.filter((l) => l.startsWith("committed")).length >= 40),
          )
          expect(run.signal).toBe("SIGKILL")
          expect(run.stderr).toBe("")
          const lastReported = Number(
            run.lines
              .filter((l) => l.startsWith("committed"))
              .at(-1)
              ?.split(" ")[1],
          )
          expect(existsSync(`${dbPath}-wal`)).toBe(true)
          expect(integrity(dbPath)).toBe("ok")
          const result = yield* Effect.gen(function* () {
            const store = yield* NoteStore.NoteStore
            return { c: yield* counts, check: yield* store.checkProjection }
          }).pipe(Effect.provide(storeLayer(dbPath)))
          expect(lastReported).toBeGreaterThan(before)
          expect(result.c.maxSeq).toBeGreaterThanOrEqual(lastReported)
          expect([result.c.notes, result.c.receipts, result.c.outbox]).toEqual([
            result.c.events,
            result.c.events,
            result.c.events,
          ])
          expect(result.check.matches).toBe(true)
        }
      }),
    60_000,
  )

  it.live(
    "rolls back a transaction that was open when the process died",
    () =>
      Effect.gen(function* () {
        const dbPath = tempDb()
        const run = yield* Effect.promise(() => runAndKill(dbPath, "mid-transaction", () => false))
        expect(run.signal).toBe("SIGKILL")
        expect(run.lines).toContain("about to crash")
        expect(integrity(dbPath)).toBe("ok")
        const c = yield* counts.pipe(Effect.provide(storeLayer(dbPath)))
        expect(c).toEqual({ events: 5, notes: 5, receipts: 5, outbox: 5, maxSeq: 5 })
      }),
    30_000,
  )
})
