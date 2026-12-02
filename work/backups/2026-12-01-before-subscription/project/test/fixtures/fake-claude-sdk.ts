/**
 * A stand-in for the Claude Agent SDK's `query`, for tests only. It starts the
 * "CLI" through the bridge's spawn function, so process and environment checks see
 * a real child, and connects to C3Code's MCP server with the header it was given.
 * It is NOT the SDK and does not speak Claude Code's protocol.
 *
 * The model name chooses a behavior: fake-ok, fake-subscription, fake-extra-server,
 * fake-token-in-args.
 */
import type { Options, SDKUserMessage, SpawnOptions } from "@anthropic-ai/claude-agent-sdk"
import { makeMcpClient } from "../../sim/mcp.ts"

export const query = ({ prompt, options }: { prompt: AsyncIterable<SDKUserMessage>; options: Options }) => {
  const mode = options.model ?? "fake-ok"
  const abort = new AbortController()
  let tools: ReadonlyArray<string> = []
  let header = ""
  const spawnOptions = (): SpawnOptions => ({
    command: options.pathToClaudeCodeExecutable ?? "",
    args: ["--output-format", "stream-json", ...(mode === "fake-token-in-args" ? ["--mcp-header", header] : [])],
    cwd: options.cwd ?? process.cwd(),
    env: options.env ?? {},
    signal: abort.signal,
  })
  let child: ReturnType<NonNullable<Options["spawnClaudeCodeProcess"]>> | null = null
  const ensureChild = () => (child ??= options.spawnClaudeCodeProcess!(spawnOptions()))
  if (mode !== "fake-token-in-args") ensureChild()

  return {
    initializationResult: async () => ({
      commands: [],
      agents: [],
      output_style: "default",
      available_output_styles: [],
      models: [],
      account: {},
    }),
    accountInfo: async () =>
      mode === "fake-subscription"
        ? { subscriptionType: "max", email: "someone@example.com", tokenSource: "claude.ai" }
        : { apiKeySource: "ANTHROPIC_API_KEY", apiProvider: "firstParty" as const },
    setMcpServers: async (servers: Record<string, any>) => {
      const server = servers.c3code
      header = String(server.headers.Authorization)
      if (mode === "fake-token-in-args") ensureChild()
      const client = makeMcpClient({ url: server.url, token: header.replace(/^Bearer /, ""), version: "2026-07-28" })
      await client.connect()
      tools = await client.tools()
      return { added: ["c3code"], removed: [], errors: {} }
    },
    mcpServerStatus: async () => [
      { name: "c3code", status: "connected", tools: tools.map((name) => ({ name })) },
      ...(mode === "fake-extra-server" ? [{ name: "other", status: "connected", tools: [] }] : []),
    ],
    close: () => {
      abort.abort()
      child?.stdin.end()
    },
    // The bridge sends nothing in R0, so this only waits until its input ends.
    [Symbol.asyncIterator]: () => {
      const input = prompt[Symbol.asyncIterator]()
      return {
        next: async () => {
          while (!(await input.next()).done);
          return { done: true as const, value: undefined }
        },
      }
    },
  }
}
