/**
 * A simulated agent: fixed behavior, no model and no network except C3Code's MCP
 * server. It shows how C3Code behaves, NOT how Claude or Codex would behave.
 */
import { spawn } from "node:child_process"
import { appendFileSync, readFileSync } from "node:fs"
import { createInterface } from "node:readline"
import type { Behavior, LogEntry, Script } from "./script.ts"

// If a test fails, nothing stays running.
setTimeout(() => process.exit(9), 60_000)

const [scriptPath, format] = process.argv.slice(2)
if (scriptPath === undefined || (format !== "sim-a" && format !== "sim-b"))
  throw new Error("usage: agent.ts <script> <format>")
const script = JSON.parse(readFileSync(scriptPath, "utf8")) as Script
const launchId = process.env.C3_LAUNCH_ID ?? ""

interface Incoming {
  readonly id: string
  readonly kind: string
  readonly body: any
}

let hello = { mcpUrl: "", token: "", role: "" }
let turnId: string | undefined
let taskId = ""
let turns = 0
let calls = 0

const log = (event: LogEntry["event"], data?: unknown) => {
  const entry = { at: Date.now(), pid: process.pid, launchId, role: hello.role, event, turnId, data }
  appendFileSync(script.log, `${JSON.stringify(entry)}\n`)
}
const write = (value: unknown) => process.stdout.write(`${JSON.stringify(value)}\n`)
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const behavior = (): Behavior => script.behavior?.[taskId === "" ? hello.role : taskId] ?? {}

// ---- MCP client ------------------------------------------------------------

let session: string | null = null
let rpcId = 0

const post = async (method: string, params?: unknown, notify = false) => {
  const response = await fetch(hello.mcpUrl, {
    method: "POST",
    headers: {
      authorization: `Bearer ${hello.token}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-06-18",
      ...(session === null ? {} : { "mcp-session-id": session }),
    },
    body: JSON.stringify({ jsonrpc: "2.0", ...(notify ? {} : { id: ++rpcId }), method, params }),
  })
  session ??= response.headers.get("mcp-session-id")
  const text = await response.text()
  return { status: response.status, body: text === "" ? null : (JSON.parse(text) as any) }
}

const connect = async () => {
  const clientInfo = { name: format, version: "0" }
  await post("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo })
  await post("notifications/initialized", undefined, true)
  const list = await post("tools/list")
  log("ready", (list.body?.result?.tools ?? []).map((tool: { name: string }) => tool.name).toSorted())
}

const call = async (name: string, args: Record<string, unknown>) => {
  // Unique across launches, like an agent that remembers nothing after a restart.
  const requestId = `${launchId.slice(0, 8)}-${++calls}`
  const once = async () => {
    log("call", { name, args: { ...args, requestId } })
    const { body } = await post("tools/call", { name, arguments: { ...args, requestId } })
    const result = body?.result
    const outcome =
      result === undefined
        ? { error: body?.error?.message ?? "no response" }
        : result.isError === true
          ? { error: result.content?.[0]?.text ?? "tool error" }
          : { ok: result.structuredContent }
    log("result", { name, ...outcome })
    return outcome as { ok?: any; error?: string }
  }
  return behavior().duplicateCalls === true ? (await Promise.all([once(), once()]))[0]! : once()
}

// ---- roles -----------------------------------------------------------------

const results = new Set<string>()

const lead = async (message: Incoming) => {
  switch (message.kind) {
    case "goal":
      if (script.assignEarly === true) await call("assign_task", { taskId: script.plan.tasks[0]!.taskId })
      await call("propose_plan", { plan: script.plan })
      // Try again while the plan is waiting for the user.
      if (script.assignEarly === true) await call("assign_task", { taskId: script.plan.tasks[0]!.taskId })
      return
    case "plan-approved":
      for (const task of script.plan.tasks) await call("assign_task", { taskId: task.taskId })
      return
    case "question": {
      const answer = script.answers?.[message.body.taskId]
      const { questionId, text } = message.body
      return answer === undefined
        ? call("ask_user", { questionId, text: `${message.body.taskId} asks: ${text}` })
        : call("answer_question", { questionId, text: answer })
    }
    case "result":
      results.add(message.body.taskId)
      if (results.size === script.plan.tasks.length && script.plan.reviewer !== null) await call("start_review", {})
      return
    case "continue": {
      for (const done of Object.keys(message.body.results)) results.add(done)
      if (message.body.plan === null) {
        return message.body.waitingForUser === null ? call("propose_plan", { plan: script.plan }) : undefined
      }
      for (const task of script.plan.tasks) {
        if (!message.body.assigned.includes(task.taskId)) await call("assign_task", { taskId: task.taskId })
      }
      return
    }
  }
}

const finish = (note: string) => call("submit_result", { summary: `${taskId} done${note}` })

const worker = async (message: Incoming) => {
  switch (message.kind) {
    case "task": {
      const ask = behavior().ask
      return ask === undefined ? finish("") : call("ask_lead", { text: ask })
    }
    case "answer":
      return finish(` using ${message.body.by}'s answer: ${message.body.text}`)
    case "continue": {
      const questions = message.body.questions as ReadonlyArray<{ status: string }>
      return questions.some((q) => q.status !== "answered") ? undefined : finish(" after continuing")
    }
  }
}

const startChild = (kind: NonNullable<Behavior["child"]>) => {
  if (kind === "orphaned-system") {
    // The middle process starts /bin/sleep in a new group, then exits, so sleep loses its parent.
    const code = `const c = require("node:child_process").spawn("/bin/sleep", ["60"], { detached: true, stdio: "ignore" }); process.stdout.write(String(c.pid)); c.unref()`
    const middle = spawn(process.execPath, ["-e", code], { stdio: ["ignore", "pipe", "ignore"] })
    return new Promise<void>((resolve) => {
      let output = ""
      middle.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()))
      middle.once("close", () => {
        log("child", { kind, pid: Number(output) })
        resolve()
      })
    })
  }
  const code = `process.on("SIGTERM", () => {}); setTimeout(() => {}, 60000)`
  const child = spawn(process.execPath, ["-e", code], { detached: kind === "new-group", stdio: "ignore" })
  child.unref()
  log("child", { kind, pid: child.pid })
  return Promise.resolve()
}

// ---- turns -----------------------------------------------------------------

const runTurn = async (id: string, input: ReadonlyArray<Incoming>) => {
  turnId = id
  turns += 1
  for (const message of input) {
    if (message.kind === "task") taskId = message.body.taskId
    if (message.kind === "continue" && hello.role === "worker") taskId = message.body.contract.taskId
  }
  const what = behavior()
  log("turn", input)
  if (format === "sim-a") write({ event: "started", turnId: id })
  else {
    await pause(40)
    write({ id, result: {} })
  }
  if (turns === 1 && what.child !== undefined) await startChild(what.child)
  if (turns === 1 && what.exitMidTurn === true) process.exit(3)
  if (turns === 1 && what.hang === true) return
  if (what.delayMs !== undefined) await pause(what.delayMs)
  for (const message of input) {
    if (hello.role === "lead") await lead(message)
    else if (hello.role === "worker") await worker(message)
    else await call("submit_review", { verdict: "no-issues", summary: "reviewed the results" })
  }
  log("turn-end")
  turnId = undefined
  write(format === "sim-a" ? { event: "completed", turnId: id } : { method: "turn/completed", params: { turnId: id } })
}

process.on("SIGTERM", () => {
  if (behavior().ignoreSigterm !== true) process.exit(0)
})

let queue: Promise<unknown> = Promise.resolve()
const lines = createInterface({ input: process.stdin })
lines.on("line", (text) => {
  const value = JSON.parse(text) as any
  const isHello = value.type === "hello" || value.method === "initialize"
  if (isHello) {
    const { mcpUrl, token, role } = format === "sim-a" ? value : value.params
    hello = { mcpUrl, token, role }
    queue = queue.then(connect)
  } else {
    const id = format === "sim-a" ? value.turnId : value.id
    const input = format === "sim-a" ? value.input : value.params.input
    queue = queue.then(() => runTurn(id, input))
  }
  // For example, the server was stopped during a call.
  queue = queue.catch((error: unknown) => log("http", { error: String(error) }))
})
lines.on("close", () => {
  const what = behavior()
  if (what.keepCalling === true) {
    setInterval(() => {
      post("tools/call", { name: "submit_result", arguments: { requestId: "orphan", summary: "from an old launch" } })
        .then(({ status }) => log("http", { status }))
        .catch(() => {})
    }, 150)
  } else if (what.ignoreEof !== true) process.exit(0)
})
