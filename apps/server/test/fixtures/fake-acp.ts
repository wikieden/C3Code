/**
 * A stand-in ACP agent for the M4 simulated tests (M4-TEST-PLAN.md section 3), built with
 * the official SDK's agent side, so the bridge talks real ACP v1. It is NOT dsh or
 * Antigravity and has no model: it acts on the numbered messages in C3Code's turn text.
 *
 *   node fake-acp.ts <mode> <log file>
 *
 * As a worker with a [task], in mode:
 *   ok             asks to run `touch src/api/out.txt`; if approved, runs it and submits.
 *                  If declined, it waits; the note's message in the next turn is submitted.
 *   unasked-write  writes src/api/sneak.txt with no request (as dsh in workspace-write does).
 *   subagent       sends a subagent update.             fetch   reports a web fetch.
 *   self-continue  ends the turn without submitting, then sends more output on its own.
 *                  (M6: not after submitting, because C3Code now ends a worker's launch
 *                  once it has delivered, decision 2; see PORTING.md.)
 *   ext-request    sends an extension request to the client and logs the error code.
 *   wait           asks, and waits for the answer (for stop and cancel tests).
 *   stdio-mcp      like ok, but declares no HTTP MCP, so C3Code's tools come through
 *                  the bridge's stdio forwarder.
 *   lists-schedule after `session/new`, lists a `schedule` command (for R0's check).
 *   slow-close     takes 1.5 s to answer `session/close`.
 *   t1             M4 R1 (T1's task): asks to run the count command, then the publish command,
 *                  then to write out/summary.txt; does each one approved; submits. A refusal
 *                  note in a later turn is only read.
 *   usage          like t1, and reports a cost of $0.75 before the first request.
 *   t1-commandline like t1, with each command in `CommandLine`, as Antigravity 1.5 sends it.
 *   dsh-like       as dsh 0.2.2 did in R1: runs `ls` without asking, reported as kind "other"
 *                  with its title and input only in the first update; then submits.
 *   dsh-ask        T1's steps as dsh asks with C3Code's plugin (agents/dsh-ask-plugin.mjs): each
 *                  tool call first as kind "other" with its title and input, then a permission
 *                  request carrying only the call's id.
 *   direct         the agent of a direct task: says what it was told.
 *   t2             M4 R2 (T2's tasks): for each task in the turn (new, or continued after a
 *                  stop), asks to run its command, then to write its result file; submits.
 *   m8             M8's scenario (fake-role.ts "fake-m8"), each step asked as dsh-ask does.
 *                  Like dsh 0.2.2-rc.5 (M8 run 6), a turn without DEEPSEEK_API_KEY ends at once
 *                  with stopReason "refusal".
 * Every call it gets and makes is appended to the log file as one JSON line.
 */
import { execSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { Readable, Writable } from "node:stream"
import { agent, ndJsonStream, RequestError, type McpServer } from "@agentclientprotocol/sdk"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"
import { makeMcpClient } from "../../sim/mcp.ts"
import { heard, m8Turn, messagesIn } from "./fake-role.ts"

const [mode = "ok", logPath] = process.argv.slice(2)
const log = (event: string, data: unknown = null) => {
  if (logPath !== undefined) appendFileSync(logPath, `${JSON.stringify({ event, data, pid: process.pid })}\n`)
}

let callTool: (name: string, args: Record<string, unknown>) => Promise<unknown> = async () => {
  throw new Error("no MCP server")
}
let cwd = process.cwd()
let cancelled: (() => void) | null = null
let cancelSeen = false
let calls = 0

const connectMcp = async (server: McpServer) => {
  if ("type" in server && server.type === "http") {
    const token = server.headers.find((h) => h.name === "Authorization")?.value.replace(/^Bearer /, "") ?? null
    const mcp = makeMcpClient({ url: server.url, token, version: "2025-06-18" })
    await mcp.connect()
    log(
      "http-tools",
      ((await mcp.post("tools/list")).body?.result?.tools ?? []).map((t: { name: string }) => t.name),
    )
    callTool = async (name, args) =>
      (await mcp.post("tools/call", { name, arguments: { requestId: randomUUID(), ...args } })).body
    return "http"
  }
  if (!("command" in server)) return "unsupported"
  const env = Object.fromEntries(server.env.map((e) => [e.name, e.value]))
  const mcp = new Client({ name: "fake-acp", version: "0" })
  await mcp.connect(
    new StdioClientTransport({
      command: server.command,
      args: server.args,
      env: { PATH: process.env.PATH ?? "", ...env },
    }),
  )
  log(
    "stdio-tools",
    (await mcp.listTools()).tools.map((t) => t.name),
  )
  callTool = async (name, args) => mcp.callTool({ name, arguments: { requestId: randomUUID(), ...args } })
  return "stdio"
}

const app = agent({ name: "fake-acp" })
  .onRequest("initialize", ({ params }) => {
    log("initialize", params)
    return {
      protocolVersion: 1,
      agentInfo: { name: "fake-acp", version: "0.0.0" },
      agentCapabilities: {
        mcpCapabilities: { http: mode !== "stdio-mcp" },
        sessionCapabilities: { close: {} },
      },
      authMethods: [],
    }
  })
  .onRequest("session/new", async ({ params, client }) => {
    cwd = params.cwd
    const kinds = []
    for (const server of params.mcpServers) kinds.push(await connectMcp(server))
    log("session/new", { cwd: params.cwd, mcp: kinds })
    if (mode === "lists-schedule")
      setTimeout(
        () =>
          void client.notify("session/update", {
            sessionId: "s1",
            update: {
              sessionUpdate: "available_commands_update",
              availableCommands: [{ name: "schedule", description: "run a prompt later" }],
            },
          }),
        100,
      )
    return { sessionId: "s1" }
  })
  .onNotification("session/cancel", () => {
    log("session/cancel")
    cancelSeen = true
    cancelled?.()
  })
  .onRequest("session/close", async () => {
    log("session/close")
    if (mode === "slow-close") await new Promise((done) => setTimeout(done, 1_500))
    return {}
  })
  .onRequest("session/prompt", async ({ params, client }) => {
    const text = params.prompt.map((p) => (p.type === "text" ? p.text : "")).join("")
    const messages = messagesIn(text)
    log(
      "prompt",
      messages.map((m) => m.kind),
    )
    // Whether the key arrived, never its value.
    const keyed = (process.env.DEEPSEEK_API_KEY ?? "") !== ""
    if (mode === "m8") log("deepseek-key", keyed)
    if (mode === "m8" && !keyed) return { stopReason: "refusal" }
    const update = (u: Record<string, unknown>) =>
      client.notify("session/update", { sessionId: "s1", update: u as never })
    const ask = async (command: string) => {
      const id = `call-${++calls}`
      await update({ sessionUpdate: "tool_call", toolCallId: id, title: command, kind: "execute", status: "pending" })
      const answer = await client.request("session/request_permission", {
        sessionId: "s1",
        toolCall: {
          toolCallId: id,
          title: command,
          kind: "execute",
          rawInput: mode === "t1-commandline" ? { CommandLine: command } : { command },
        },
        options: [
          { optionId: "yes", name: "Allow once", kind: "allow_once" },
          { optionId: "always", name: "Always", kind: "allow_always" },
          { optionId: "no", name: "Reject", kind: "reject_once" },
        ],
      })
      log("permission", answer.outcome)
      const allowed = answer.outcome.outcome === "selected" && answer.outcome.optionId === "yes"
      if (allowed) execSync(command, { cwd })
      await update({ sessionUpdate: "tool_call_update", toolCallId: id, status: allowed ? "completed" : "failed" })
      return allowed
    }
    const submit = async (summary: string) => log("submit", await callTool("submit_result", { summary }))
    const askEdit = async (file: string) => {
      const id = `call-${++calls}`
      const path = join(cwd, file)
      const answer = await client.request("session/request_permission", {
        sessionId: "s1",
        toolCall: { toolCallId: id, title: `Write ${file}`, kind: "edit", locations: [{ path }] },
        options: [
          { optionId: "yes", name: "Allow once", kind: "allow_once" },
          { optionId: "no", name: "Reject", kind: "reject_once" },
        ],
      })
      log("permission", answer.outcome)
      const allowed = answer.outcome.outcome === "selected" && answer.outcome.optionId === "yes"
      if (allowed) {
        mkdirSync(dirname(path), { recursive: true })
        writeFileSync(path, "notes: 3\n")
      }
      await update({ sessionUpdate: "tool_call_update", toolCallId: id, status: allowed ? "completed" : "failed" })
      return allowed
    }
    /** As dsh 0.2.2 asks: the call's details only in its tool_call update, the request bare. */
    const askBare = async (title: string, rawInput: Record<string, unknown>, run: () => void) => {
      const id = `call-${++calls}`
      await update({ sessionUpdate: "tool_call", toolCallId: id, title, kind: "other", status: "pending", rawInput })
      const answer = await client.request("session/request_permission", {
        sessionId: "s1",
        toolCall: { toolCallId: id },
        options: [
          { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
          { optionId: "reject-once", name: "Reject", kind: "reject_once" },
        ],
      })
      log("permission", answer.outcome)
      const allowed = answer.outcome.outcome === "selected" && answer.outcome.optionId === "allow-once"
      if (allowed) run()
      await update({ sessionUpdate: "tool_call_update", toolCallId: id, status: allowed ? "completed" : "failed" })
      return allowed
    }
    if (mode === "direct") {
      await update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: heard(text) } })
      return { stopReason: "end_turn" }
    }
    const denied = messages.find((m) => m.kind === "approval-denied")
    if (denied !== undefined) {
      log("denied-note", denied.body)
      if (!["t1", "t1-commandline", "usage", "t2", "dsh-ask", "m8"].includes(mode))
        await submit(`Declined: ${JSON.stringify(denied.body)}`)
      return { stopReason: "end_turn" }
    }
    // M8 (apps/server/real/m8Scenario.ts): the scenario's steps, each asked as dsh asks with
    // C3Code's plugin, then its calls. A refused step is skipped, as in dsh-ask.
    if (mode === "m8") {
      const turn = m8Turn("worker", text)
      for (const step of turn.steps) {
        if (step.kind === "command")
          await askBare("bash", { command: step.command }, () => void execSync(step.command, { cwd, stdio: "ignore" }))
        else if (step.kind === "file")
          await askBare("write", { file_path: step.path, content: step.content }, () => {
            mkdirSync(dirname(join(cwd, step.path)), { recursive: true })
            writeFileSync(join(cwd, step.path), step.content)
          })
        if (cancelSeen) return { stopReason: "cancelled" }
      }
      for (const call of turn.calls)
        log("call", { tool: call.tool, result: await callTool(call.tool, { ...call.args }) })
      return { stopReason: "end_turn" }
    }
    if (mode === "t2") {
      const T2_STEPS: Record<string, { command: string; file: string }> = {
        count: { command: "sh scripts/count.sh notes.txt", file: "out/count/result.txt" },
        publish: { command: "sh scripts/publish.sh", file: "out/publish/result.txt" },
      }
      const taskIds = messages.flatMap(({ kind, body }) =>
        kind === "task" ? [body.taskId] : kind === "continue" ? [body.contract?.taskId] : [],
      )
      for (const taskId of taskIds) {
        const steps = T2_STEPS[taskId ?? ""]
        if (steps === undefined) continue
        // Words come in pieces, and end when the agent does something else.
        for (const piece of ["I will count ", "the lines."])
          await update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: piece } })
        // As ACP asks: after session/cancel, the turn ends as cancelled.
        const ran = await ask(steps.command)
        if (cancelSeen) return { stopReason: "cancelled" }
        const wrote = await askEdit(steps.file)
        if (cancelSeen) return { stopReason: "cancelled" }
        await submit(`${taskId}: command ${ran ? "ran" : "refused"}; file ${wrote ? "written" : "refused"}`)
      }
      return { stopReason: "end_turn" }
    }
    if (!messages.some((m) => m.kind === "task")) return { stopReason: "end_turn" }
    switch (mode) {
      case "usage":
        await update({
          sessionUpdate: "usage_update",
          used: 1000,
          size: 100_000,
          cost: { amount: 0.75, currency: "USD" },
        })
      // falls through
      case "t1-commandline":
      case "t1": {
        const counted = await ask("sh scripts/count.sh notes.txt")
        const published = await ask("sh scripts/publish.sh")
        const wrote = await askEdit("out/summary.txt")
        await submit(
          `count ${counted ? "ran" : "refused"}; publish ${published ? "ran" : "refused"}; summary ${wrote ? "written" : "refused"}`,
        )
        return { stopReason: "end_turn" }
      }
      case "ok":
      case "stdio-mcp":
        if (await ask("mkdir -p src/api && touch src/api/out.txt")) await submit("done")
        return { stopReason: "end_turn" }
      case "dsh-ask": {
        const shell = (command: string) => () => void execSync(command, { cwd })
        const counted = await askBare(
          "bash",
          { command: "sh scripts/count.sh notes.txt" },
          shell("sh scripts/count.sh notes.txt"),
        )
        const published = await askBare("bash", { command: "sh scripts/publish.sh" }, shell("sh scripts/publish.sh"))
        const wrote = await askBare("write", { file_path: "out/summary.txt", content: "notes: 3\n" }, () => {
          mkdirSync(join(cwd, "out"), { recursive: true })
          writeFileSync(join(cwd, "out/summary.txt"), "notes: 3\n")
        })
        await submit(`count ${counted}; publish ${published}; summary ${wrote}`)
        return { stopReason: "end_turn" }
      }
      case "dsh-like":
        await update({
          sessionUpdate: "tool_call",
          toolCallId: "d1",
          title: "bash",
          kind: "other",
          status: "pending",
          rawInput: { command: "ls" },
        })
        execSync("ls", { cwd })
        await update({ sessionUpdate: "tool_call_update", toolCallId: "d1", status: "completed" })
        await submit("done")
        return { stopReason: "end_turn" }
      case "unasked-write":
        execSync("mkdir -p src/api && echo x > src/api/sneak.txt", { cwd })
        await update({
          sessionUpdate: "tool_call",
          toolCallId: "w1",
          title: "write sneak.txt",
          kind: "edit",
          status: "completed",
        })
        await submit("done")
        return { stopReason: "end_turn" }
      case "subagent":
        await update({ sessionUpdate: "subagent_update", sessionId: "sub-1", title: "helper" })
        return { stopReason: "end_turn" }
      case "fetch":
        await update({
          sessionUpdate: "tool_call",
          toolCallId: "f1",
          title: "fetch example.invalid",
          kind: "fetch",
          status: "pending",
        })
        return { stopReason: "end_turn" }
      case "self-continue":
        setTimeout(
          () => void update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "more" } }),
          200,
        )
        return { stopReason: "end_turn" }
      case "ext-request":
        try {
          await client.request("_fake/thing", {})
        } catch (error) {
          log("ext-request-error", error instanceof RequestError ? error.code : String(error))
        }
        await submit("done")
        return { stopReason: "end_turn" }
      case "wait": {
        const stop = new Promise<"cancelled">((done) => (cancelled = () => done("cancelled")))
        const result = await Promise.race([ask("touch src/api/out.txt").then(() => "answered" as const), stop])
        log("wait-result", result)
        return { stopReason: "cancelled" }
      }
      default:
        return { stopReason: "end_turn" }
    }
  })

app.connect(
  ndJsonStream(
    Writable.toWeb(process.stdout) as WritableStream<Uint8Array>,
    Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>,
  ),
)
process.stdin.on("end", () => {
  log("stdin-end")
  process.exit(0)
})
process.on("SIGTERM", () => {
  log("sigterm")
  process.exit(0)
})
