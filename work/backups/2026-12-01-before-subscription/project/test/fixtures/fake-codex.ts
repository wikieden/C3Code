/**
 * A stand-in for `codex app-server`, for tests only. It answers the requests the
 * bridge sends, in the shapes of Codex 0.172.0's stable schema, and connects to
 * C3Code's MCP server with the header it was given. It is NOT Codex.
 *
 * The model name chooses a behavior: fake-ok, fake-chatgpt, fake-leak-file,
 * fake-unknown, fake-approval, fake-extra-server, fake-config-ignored.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { makeMcpClient } from "../../sim/mcp.ts"

const codexHome = process.env.CODEX_HOME ?? ""
const config = readFileSync(join(codexHome, "config.toml"), "utf8")
const mode = /^model = "([^"]+)"/m.exec(config)?.[1] ?? "fake-ok"
const write = (value: unknown) => process.stdout.write(`${JSON.stringify(value)}\n`)
const notify = (method: string, params: unknown) => write({ method, params })

let approvalAnswered: (body: any) => void = () => {}
const approval = new Promise<any>((done) => (approvalAnswered = done))
let tools: ReadonlyArray<string> = []

const effective = () => ({
  model: mode,
  model_provider: config.includes('model_provider = "c3code-openai"') ? "c3code-openai" : "openai",
  approval_policy: "on-request",
  sandbox_mode: "read-only",
  web_search: "disabled",
  analytics: { enabled: false },
  features: { shell_tool: false, multi_agent: false },
  // Codex may ignore a setting it does not know. This mode shows what R0 does then.
  agents: mode === "fake-config-ignored" ? undefined : { enabled: false },
  shell_environment_policy: { inherit: "none" },
  mcp_servers: {},
})

const handle = async (message: any) => {
  const { id, method, params } = message
  if (method === undefined) return approvalAnswered(message)
  switch (method) {
    case "initialize":
      return write({
        id,
        result: { userAgent: "fake-codex/0.172.0", codexHome, platformFamily: "unix", platformOs: "macos" },
      })
    case "initialized":
      return
    case "account/read":
      return write({
        id,
        result:
          mode === "fake-chatgpt"
            ? { account: { type: "chatgpt", email: null, planType: "plus" }, requiresOpenaiAuth: true }
            : { account: null, requiresOpenaiAuth: false },
      })
    case "config/read":
      return write({ id, result: { config: effective(), origins: {} } })
    case "thread/start": {
      const server = params.config["mcp_servers.c3code"]
      const token = String(server.http_headers.Authorization).replace(/^Bearer /, "")
      const sessions = join(codexHome, "sessions")
      mkdirSync(sessions, { recursive: true })
      const sessionFile = join(sessions, "rollout.jsonl")
      // A real CLI might save its settings with the thread. This mode does, with the header.
      writeFileSync(sessionFile, mode === "fake-leak-file" ? JSON.stringify(params.config) : '{"type":"session"}\n')
      notify("mcpServer/startupStatus/updated", { name: "c3code", status: "starting" })
      const client = makeMcpClient({ url: server.url, token, version: "2025-06-18", negotiate: true })
      await client.connect()
      tools = await client.tools()
      if (mode === "fake-unknown") notify("remoteControl/somethingNew", {})
      if (mode === "fake-approval") {
        write({
          id: "req-1",
          method: "item/commandExecution/requestApproval",
          params: { threadId: "thr-1", turnId: "t", itemId: "i" },
        })
        const reply = await approval
        // Only a correct refusal lets this fake report ready.
        if (reply.id !== "req-1" || reply.result?.decision !== "decline") return
      }
      notify("thread/started", { thread: { id: "thr-1" } })
      notify("mcpServer/startupStatus/updated", { name: "c3code", status: "ready" })
      return write({
        id,
        result: {
          thread: { id: "thr-1", path: sessionFile, ephemeral: false, cliVersion: "0.172.0" },
          approvalPolicy: params.approvalPolicy,
          approvalsReviewer: params.approvalsReviewer,
          sandbox: { type: "readOnly", networkAccess: false },
          instructionSources: [],
          model: params.model,
          modelProvider: effective().model_provider,
          cwd: params.cwd,
        },
      })
    }
    case "mcpServerStatus/list": {
      const entry = (name: string) => ({
        name,
        authStatus: "bearerToken",
        resources: [],
        resourceTemplates: [],
        tools: Object.fromEntries(tools.map((t) => [t, { name: t, inputSchema: {} }])),
        toolsError: null,
      })
      return write({
        id,
        result: { data: mode === "fake-extra-server" ? [entry("c3code"), entry("other")] : [entry("c3code")] },
      })
    }
    default:
      return write({ id, error: { code: -32601, message: `fake does not know ${method}` } })
  }
}

createInterface({ input: process.stdin })
  .on("line", (text) => void handle(JSON.parse(text)))
  .on("close", () => process.exit(0))
setTimeout(() => process.exit(9), 120_000).unref()
