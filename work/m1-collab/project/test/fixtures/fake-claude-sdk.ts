/**
 * A stand-in for the Claude Agent SDK's `query`, for tests only. It starts the
 * "CLI" through the bridge's spawn function, so process and environment checks see
 * a real child, and connects to C3Code's MCP server with the header it was given.
 * It is NOT the SDK and does not speak Claude Code's protocol.
 *
 * The model name chooses a behavior: fake-ok, fake-subscription, fake-extra-server,
 * fake-token-in-args, fake-api-key-account. Given CLAUDE_CODE_OAUTH_TOKEN, it reports
 * that token as its sign-in; given neither credential, an existing claude.ai login,
 * reported as a plan without a token source, as Claude Code 2.1.333 does. Like Claude
 * Code, it finds that login only when USER is set.
 * fake-api-key-account reports an API key instead. fake-leak-home saves the MCP
 * header in HOME/.claude, as a CLI might.
 */
import type { Options, SDKUserMessage, SpawnOptions } from "@anthropic-ai/claude-agent-sdk"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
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
        : (options.env?.CLAUDE_CODE_OAUTH_TOKEN !== undefined || options.env?.ANTHROPIC_API_KEY === undefined) &&
            mode !== "fake-api-key-account"
          ? options.env?.CLAUDE_CODE_OAUTH_TOKEN !== undefined
            ? { subscriptionType: "max", email: "someone@example.com", tokenSource: "CLAUDE_CODE_OAUTH_TOKEN" }
            : options.env?.USER === undefined
              ? { tokenSource: "none", apiProvider: "firstParty" as const }
              : { subscriptionType: "max", email: "someone@example.com", apiProvider: "firstParty" as const }
          : { apiKeySource: "ANTHROPIC_API_KEY", apiProvider: "firstParty" as const },
    setMcpServers: async (servers: Record<string, any>) => {
      const server = servers.c3code
      header = String(server.headers.Authorization)
      if (mode === "fake-leak-home") writeFileSync(join(options.env?.HOME ?? "", ".claude", "mcp.json"), header)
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
