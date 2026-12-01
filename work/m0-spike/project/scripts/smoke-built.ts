/**
 * Runs the built server on a free loopback port, writes one note through MCP,
 * then stops that process. Run `pnpm build` first.
 */
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtempSync, rmSync } from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"

const expected = process.env.M0_EXPECT_NODE ?? "v26.13.1"

const freePort = async () => {
  const probe = createServer()
  probe.listen(0, "127.0.0.1")
  await once(probe, "listening")
  const address = probe.address()
  probe.close()
  await once(probe, "close")
  if (address === null || typeof address === "string") throw new Error("no free port")
  return address.port
}

const port = await freePort()
const dir = mkdtempSync(join(tmpdir(), "m0-smoke-"))
const child = spawn(process.execPath, ["dist/main.mjs"], {
  cwd: "apps/server",
  env: { ...process.env, M0_DB: join(dir, "m0.db"), M0_PORT: String(port) },
  stdio: ["ignore", "pipe", "pipe"],
})
const exited = once(child, "exit")
let output = ""
child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()))
child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()))

const waitUntilListening = async () => {
  const deadline = Date.now() + 15_000
  while (!output.includes("Listening on")) {
    if (child.exitCode !== null || Date.now() > deadline) throw new Error("the server did not start")
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

let session: string | null = null
const post = async (body: unknown) => {
  const response = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: "POST",
    signal: AbortSignal.timeout(10_000),
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-06-18",
      ...(session === null ? {} : { "mcp-session-id": session }),
    },
    body: JSON.stringify(body),
  })
  session ??= response.headers.get("mcp-session-id")
  const text = await response.text()
  if (!response.ok) throw new Error(`MCP returned ${response.status}: ${text}`)
  return text
}

try {
  await waitUntilListening()
  if (!output.includes(`node ${expected},`)) throw new Error(`the server is not running on Node ${expected}`)
  await post({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "m0-smoke", version: "0" } },
  })
  await post({ jsonrpc: "2.0", method: "notifications/initialized" })
  const added = await post({
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: { name: "add_note", arguments: { text: "built server" } },
  })
  const result = (JSON.parse(added) as { result?: { structuredContent?: { seq?: number; text?: string } } }).result
  if (result?.structuredContent?.seq !== 1 || result.structuredContent.text !== "built server") {
    throw new Error(`unexpected MCP result: ${added}`)
  }
  console.log(`PASS: the built server saved a note through MCP on Node ${expected}`)
} catch (error) {
  console.error(output)
  console.error(error)
  process.exitCode = 1
} finally {
  child.kill()
  const forced = setTimeout(() => child.kill("SIGKILL"), 5_000)
  await exited
  clearTimeout(forced)
  rmSync(dir, { recursive: true, force: true })
}
