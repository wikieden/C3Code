/**
 * ptyd's entry point (O1). Started detached by its first client (client.ts, ensurePtyd) so
 * it outlives the server and the desktop app:
 *   node apps/ptyd/src/main.ts --socket <path> [--max-terminals n] [--buffer-chars n]
 * Exit codes: 0 stopped, or a live ptyd already owns the socket; 2 bad arguments; 3 the
 * socket's owner could not be told alive or dead (nothing was changed).
 */
import { Daemon } from "./daemon.ts"
import { ensureSpawnHelper } from "./spawnHelper.ts"

const args = process.argv.slice(2)
const flag = (name: string) => {
  const at = args.indexOf(`--${name}`)
  return at === -1 ? undefined : args[at + 1]
}
const number = (name: string) => {
  const text = flag(name)
  if (text === undefined) return undefined
  const value = Number(text)
  if (!Number.isInteger(value) || value < 1) {
    console.error(`--${name} needs a positive whole number`)
    process.exit(2)
  }
  return value
}

const socket = flag("socket") ?? process.env.C3_PTYD_SOCKET
if (socket === undefined) {
  console.error("ptyd needs --socket <path>")
  process.exit(2)
}

const helper = ensureSpawnHelper()
if (helper !== null) console.log(`made node-pty's spawn-helper executable: ${helper}`)

const maxTerminals = number("max-terminals")
const bufferChars = number("buffer-chars")
const daemon = new Daemon({
  socket,
  ...(maxTerminals === undefined ? {} : { maxTerminals }),
  ...(bufferChars === undefined ? {} : { bufferChars }),
})
const result = await daemon.start()
if (result._tag === "taken") {
  console.log(`a ptyd is already running on ${socket}`)
  process.exit(0)
}
if (result._tag === "unknown") {
  console.error(result.reason)
  process.exit(3)
}
// Detached from whoever started it: a hangup of their terminal does not stop ptyd.
process.on("SIGHUP", () => {})
for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, () => void daemon.stop())
await daemon.stopped
process.exit(0)
