/**
 * A small MCP client for both versions C3Code supports. They work differently:
 *   2025-06-18  starts with `initialize` and then uses a session
 *   2026-07-28  has no session, so every request describes itself
 */
export type McpVersion = "2025-06-18" | "2026-07-28"

export interface McpClientOptions {
  readonly url: string
  readonly token: string | null
  readonly version: string
  readonly session?: string | undefined
  /** Use the version the server offers, as real clients do. Otherwise keep asking for `version`. */
  readonly negotiate?: boolean | undefined
}

export const makeMcpClient = (options: McpClientOptions) => {
  let { version } = options
  // Every version before 2026-07-28 starts with `initialize`.
  const stateless = version >= "2026-07-28"
  let session = options.session ?? null
  let id = 0

  const post = async (method: string, params: Record<string, unknown> = {}) => {
    const meta = {
      "io.modelcontextprotocol/protocolVersion": version,
      "io.modelcontextprotocol/clientCapabilities": {},
      "io.modelcontextprotocol/clientInfo": { name: "m1-client", version: "0" },
    }
    const response = await fetch(options.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": version,
        ...(options.token === null ? {} : { authorization: `Bearer ${options.token}` }),
        ...(session === null ? {} : { "mcp-session-id": session }),
        ...(stateless ? { "mcp-method": method } : {}),
        ...(stateless && typeof params.name === "string" ? { "mcp-name": params.name } : {}),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        ...(method.startsWith("notifications/") ? {} : { id: ++id }),
        method,
        params: stateless ? { ...params, _meta: meta } : params,
      }),
    })
    if (!stateless) session ??= response.headers.get("mcp-session-id")
    const text = await response.text()
    const data = text.startsWith("{") ? text : (/^data: ?(\{.*\})$/m.exec(text)?.[1] ?? null)
    return { status: response.status, body: data === null ? null : (JSON.parse(data) as any) }
  }

  return {
    post,
    session: () => session,
    connect: async () => {
      if (stateless) return post("server/discover")
      const first = await post("initialize", {
        protocolVersion: version,
        capabilities: {},
        clientInfo: { name: "m1-client", version: "0" },
      })
      const offered: unknown = first.body?.result?.protocolVersion
      if (options.negotiate === true && typeof offered === "string") version = offered
      if (first.status === 200) await post("notifications/initialized")
      return first
    },
    tools: async (): Promise<ReadonlyArray<string>> => {
      const { body } = await post("tools/list")
      return ((body?.result?.tools ?? []) as ReadonlyArray<{ name: string }>).map((tool) => tool.name).toSorted()
    },
    /**
     * Ends the MCP session as Codex does when it shuts down: DELETE with the session id.
     * Returns the HTTP status, or null when there is no session (2026-07-28 has none).
     */
    close: async (): Promise<number | null> => {
      if (stateless || session === null) return null
      const response = await fetch(options.url, {
        method: "DELETE",
        headers: {
          "mcp-protocol-version": version,
          "mcp-session-id": session,
          ...(options.token === null ? {} : { authorization: `Bearer ${options.token}` }),
        },
      })
      await response.text()
      return response.status
    },
    call: async (name: string, args: unknown) => {
      const { status, body } = await post("tools/call", { name, arguments: args })
      const result = body?.result
      if (status === 200 && result !== undefined && result.isError !== true) {
        return { status, ok: result.structuredContent as any, error: null }
      }
      return { status, ok: null, error: String(body?.error?.message ?? result?.content?.[0]?.text ?? status) }
    },
  }
}
