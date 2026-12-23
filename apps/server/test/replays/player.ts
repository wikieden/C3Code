/**
 * Plays one replay file in place of an agent (M5 plan 2.7), one JSON line per message on
 * stdin and stdout:
 *
 *   node player.ts --dir <replays> --state <folder>
 *
 * In place of a bridge ("bridge" level), C3Code's real adapter reads what it sends; in place
 * of an ACP agent ("acp" level), the real ACP bridge does. The launch is found from the
 * folder it runs in (the agent's id) and how many times that agent has started. A line
 * that differs from the recording stops the player; the first difference is written to
 * `<state>/<agent>.<launch>.report.json`, which the test reads.
 */
import { randomUUID } from "node:crypto"
import { existsSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs"
import { basename, join } from "node:path"
import { createInterface } from "node:readline"
import { makeMcpClient } from "../../sim/mcp.ts"
import { type Difference, fill, type Header, type Json, match, MCP_URL, type Step } from "./replay.ts"

const args = new Map<string, string>()
for (let i = 2; i < process.argv.length; i += 2) args.set(process.argv[i]!.replace(/^--/, ""), process.argv[i + 1]!)
const dir = args.get("dir")!
const state = args.get("state")!

const agentId = basename(process.cwd())
const counter = join(state, `${agentId}.count`)
const launch = (existsSync(counter) ? Number(readFileSync(counter, "utf8")) : 0) + 1
writeFileSync(counter, String(launch))
const reportPath = join(state, `${agentId}.${launch}.report.json`)

const file = join(dir, `${agentId}.${launch}.jsonl`)
const [header, ...steps] = readFileSync(file, "utf8")
  .split("\n")
  .filter((line) => line !== "")
  .map((line) => JSON.parse(line) as Json)
const { level } = header as unknown as Header

const bound = new Map<string, string>([
  ["cwd", process.cwd()],
  ["realcwd", realpathSync(process.cwd())],
])
let at = 0
let token: string | null = null
let mcpUrl: string | null = null
let mcp: ReturnType<typeof makeMcpClient> | null = null

/** Put in place in one step: the test reads the reports while the players still run. */
const report = (extra: Record<string, unknown>) => {
  const text = JSON.stringify({ file: basename(file), level, step: at, steps: steps.length, ...extra })
  writeFileSync(`${reportPath}.tmp`, text)
  renameSync(`${reportPath}.tmp`, reportPath)
}

const fail = (difference: Difference | string) => {
  report({ mismatch: difference })
  process.stderr.write(`replay ${basename(file)}: differs at step ${at + 1}: ${JSON.stringify(difference)}\n`)
  process.exit(3)
}

/** Finds the MCP address and credential C3Code gave the agent. */
const sniff = (value: Json) => {
  if (typeof value === "string") {
    const url = value.match(MCP_URL)?.[0]
    if (url !== undefined) mcpUrl = url
    const bearer = /^Bearer (\S+)$/.exec(value)?.[1]
    if (bearer !== undefined) token = bearer
    return
  }
  if (Array.isArray(value)) return value.forEach(sniff)
  if (value !== null && typeof value === "object") {
    for (const [key, inner] of Object.entries(value)) {
      if (key === "token" && typeof inner === "string") token = inner
      sniff(inner)
    }
  }
}

/** Like every agent: connect and list the tools before saying it is ready. */
const connect = async () => {
  if (mcp !== null || token === null || mcpUrl === null) return
  mcp = makeMcpClient({ url: mcpUrl, token, version: "2025-06-18", negotiate: true })
  await mcp.connect()
  await mcp.tools()
}

const send = (line: Json) => process.stdout.write(`${JSON.stringify(line)}\n`)

/** Sends and calls until the next line C3Code must send. */
const advance = async () => {
  while (at < steps.length) {
    const step = steps[at] as unknown as Step
    if ("to" in step) return
    await connect()
    if ("from" in step) {
      send(fill(step.from, bound, () => randomUUID()))
    } else {
      if (mcp === null) return fail("a tool call before the agent had C3Code's MCP address")
      const params = fill(step.call.params, bound, () => randomUUID())
      const { ok, error } = await mcp.call(step.call.tool, params)
      const actual: Json = ok !== null ? { result: ok } : { rejected: error }
      const expected = step.result as { readonly result?: Json; readonly rejected?: Json }
      if (expected.rejected !== undefined) {
        if (ok !== null) return fail({ path: "$.result", expected: step.result, actual })
      } else {
        const difference = match(step.result, actual, bound)
        if (difference !== null) return fail(difference)
      }
    }
    at++
  }
  report({ done: true })
}

let queue = advance()

const end = () =>
  void queue.then(() => {
    // Stopped: what is left may only be the agent's own last words, never a line C3Code owed.
    const owed = steps.slice(at).filter((step) => "to" in (step as object)).length
    report(owed === 0 ? { done: true, stoppedAt: at } : { mismatch: `ended with ${owed} expected lines not sent` })
    process.exit(0)
  })

createInterface({ input: process.stdin })
  .on("line", (text) => {
    queue = queue.then(async () => {
      const actual = JSON.parse(text) as Json
      sniff(actual)
      const step = steps[at] as unknown as Step | undefined
      if (step === undefined || !("to" in step)) return fail({ path: "$", expected: null, actual })
      const difference = match(step.to, actual, bound)
      if (difference !== null) return fail(difference)
      at++
      await advance()
    })
  })
  .on("close", () => end())
// A stop closes the input and sends this at about the same time: the report comes first either way.
process.on("SIGTERM", () => end())
