import * as NodeRuntime from "@effect/platform-node/NodeRuntime"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { mkdirSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { makeLayer } from "./server.ts"

const dbPath = resolve(process.env.M0_DB ?? ".data/m0.db")
const port = Number(process.env.M0_PORT ?? 4317)
// Loopback only. M0 has no authentication, so it must never listen elsewhere.
const host = "127.0.0.1"
mkdirSync(dirname(dbPath), { recursive: true })

const program = Effect.log(`m0 server on http://${host}:${port}, node ${process.version}, db ${dbPath}`).pipe(
  Effect.andThen(Layer.launch(makeLayer({ host, port, dbPath }))),
)

NodeRuntime.runMain(program)
