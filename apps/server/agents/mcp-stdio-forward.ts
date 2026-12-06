/**
 * M4: a stdio MCP server that forwards to C3Code's HTTP MCP endpoint, for an ACP agent
 * that declares no HTTP MCP support (Antigravity 1.5.24, ACP-FINDINGS 3.2).
 *
 *   node agents/mcp-stdio-forward.ts --url <C3Code MCP URL>      (credential: C3_MCP_TOKEN)
 *
 * It lists and calls C3Code's tools for the agent and nothing else: no resources, no
 * prompts. It holds only this launch's credential, which C3Code refuses once the launch
 * has stopped, so a forwarder left running can do nothing. ACP lets a client give a stdio
 * server only a command, arguments and environment, so the credential is in the
 * environment (never in the arguments), and the forwarder removes it from its own.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { Server } from "@modelcontextprotocol/sdk/server/index.js"
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js"
import { readArgs } from "./common.ts"

const args = readArgs(process.argv.slice(2), ["url"])
const token = process.env.C3_MCP_TOKEN ?? ""
delete process.env.C3_MCP_TOKEN
if (token === "") {
  process.stderr.write("mcp-stdio-forward: C3_MCP_TOKEN is not set\n")
  process.exit(2)
}

const upstream = new Client({ name: "c3code-mcp-forward", version: "0.0.0" })
await upstream.connect(
  new StreamableHTTPClientTransport(new URL(args.url), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  }),
)

const server = new Server({ name: "c3code", version: "0.0.0" }, { capabilities: { tools: {} } })
server.setRequestHandler(ListToolsRequestSchema, async (request) => upstream.listTools(request.params))
server.setRequestHandler(CallToolRequestSchema, async (request) => upstream.callTool(request.params))
const stdio = new StdioServerTransport()
// The MCP transport reports its end through this property; it is not an event target.
// oxlint-disable-next-line unicorn/prefer-add-event-listener
stdio.onclose = () => {
  void upstream.close().finally(() => process.exit(0))
}
await server.connect(stdio)
