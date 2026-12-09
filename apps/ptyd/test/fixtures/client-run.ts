// Stands in for the server in the restart test: starts ptyd if needed, opens a fake agent's
// terminal, and prints each output it receives as a JSON line, until it is killed.
import { ensurePtyd } from "../../src/client.ts"
import { baseEnv, FAKE_AGENT } from "../helpers.ts"

const [socket, terminalId, cwd] = process.argv.slice(2) as [string, string, string]
const { client, started } = await ensurePtyd({ socket })
const terminal = await client.open({
  terminalId,
  file: process.execPath,
  args: [FAKE_AGENT],
  cwd,
  env: baseEnv({ TICK_MS: "20" }),
  cols: 80,
  rows: 24,
})
const say = (m: unknown) => process.stdout.write(`${JSON.stringify(m)}\n`)
say({ started, daemonId: client.daemonId, daemonPid: client.daemonPid, pid: terminal.pid })
client.onOutput((_, offset, data) => say({ offset, data }))
const first = await client.attach(terminalId, 0)
say({ offset: first.start, data: first.data })
