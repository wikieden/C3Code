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
 *
 * Turns: each user message from the bridge is one turn. The fake calls C3Code's
 * propose_plan through MCP, then answers as Claude Code 2.1.333 does: an assistant
 * message stamped with the message's uuid, the tool result, and one result stamped
 * the same way. fake-turn-bash uses a built-in tool instead, fake-turn-hook reports
 * a hook, fake-turn-max-turns ends with error_max_turns, fake-turn-wrong-stamp stamps
 * a uuid that is not the turn's, fake-turn-builtin-tools lists a built-in tool when the
 * turn starts. Around each turn it sends `command_lifecycle` for the message's uuid:
 * queued and started first, completed after the result. fake-turn-foreign-command
 * also reports a command it queued itself, and fake-turn-cancelled cancels the message
 * before its turn starts. fake-turn-plugin keeps its built-in plugins on. fake-t1-ls runs
 * `ls` first, without asking unless the settings ask about Bash, as Claude Code does.
 */
import type { Options, PermissionResult, SDKUserMessage, SpawnOptions } from "@anthropic-ai/claude-agent-sdk"
import { execSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { makeMcpClient } from "../../sim/mcp.ts"
import { callsFor, delayFor, heard, roleOf, stepsFor } from "./fake-role.ts"

const BUILTIN = ["cc-plugin-agents-md", "cc-plugin-privacy", "cc-plugin-plugin-authoring", "cc-plugin-verbs"]

export const query = ({ prompt, options }: { prompt: AsyncIterable<SDKUserMessage>; options: Options }) => {
  const mode = options.model ?? "fake-ok"
  let client: ReturnType<typeof makeMcpClient> | null = null
  let calls = 0
  let initSent = false
  // For the test of what the bridge gives Claude Code: its options, next to the launch's TMPDIR.
  if (mode === "fake-t2-long") {
    const { systemPrompt, tools, settings, settingSources, skills } = options
    writeFileSync(
      join(dirname(options.env!.TMPDIR!), "options.json"),
      JSON.stringify({
        systemPrompt,
        tools,
        settings,
        settingSources,
        skills,
        autoMemoryOff: options.env!.CLAUDE_CODE_DISABLE_AUTO_MEMORY,
      }),
    )
  }

  /** Everything Claude Code would send for one turn. */
  const answer = async (
    message: SDKUserMessage,
    emit: (items: ReadonlyArray<Record<string, unknown>>) => void,
  ): Promise<ReadonlyArray<Record<string, unknown>>> => {
    const session_id = options.sessionId ?? "fake"
    const stamp = mode === "fake-turn-wrong-stamp" ? randomUUID() : message.uuid
    const out: Array<Record<string, unknown>> = []
    const lifecycle = (state: string, command_uuid = message.uuid) => ({
      type: "command_lifecycle",
      command_uuid,
      state,
      uuid: randomUUID(),
      session_id,
    })
    out.push(lifecycle("queued"))
    if (mode === "fake-turn-cancelled") return [...out, lifecycle("cancelled")]
    out.push(lifecycle("started"))
    if (mode === "fake-turn-foreign-command") out.push(lifecycle("started", randomUUID()))
    if (!initSent)
      out.push({
        type: "system",
        subtype: "init",
        session_id,
        uuid: randomUUID(),
        tools: [
          ...tools.map((name) => `mcp__c3code__${name}`),
          ...(mode === "fake-turn-builtin-tools" ? ["Bash"] : []),
          // As Claude Code lists the built-in tools it was given (M3 worker tools).
          ...(Array.isArray(options.tools) ? options.tools : []),
        ],
        mcp_servers: [{ name: "c3code", status: "connected" }],
        skills: options.skills === undefined ? ["users-own-skill"] : [],
        // Claude Code 2.1.333 turns these on itself, unless the flag settings turn them off.
        plugins: BUILTIN.filter((name) => {
          const settings = typeof options.settings === "object" ? options.settings : {}
          const enabled = (settings as { enabledPlugins?: Record<string, unknown> }).enabledPlugins
          return mode === "fake-turn-plugin" || enabled?.[`${name}@builtin`] !== false
        }).map((name) => ({ name, path: "builtin", source: `${name}@builtin` })),
        agents: ["general-purpose"],
        slash_commands: ["compact"],
        model: options.model,
        permissionMode: options.permissionMode ?? "default",
      })
    initSent = true
    if (mode === "fake-turn-hook") out.push({ type: "system", subtype: "hook_started", session_id, uuid: randomUUID() })
    const content = message.message.content
    const text =
      typeof content === "string"
        ? content
        : content.map((block) => (block.type === "text" ? block.text : "")).join("\n")
    const role = roleOf(tools)
    // As in R2 pairing A run 2: the API keeps failing, so the turn ends with an error and no usage.
    if (mode === "fake-turn-api-retry") {
      const retry = (attempt: number) => ({
        type: "system",
        subtype: "api_retry",
        attempt,
        max_retries: 10,
        retry_delay_ms: 500 * attempt,
        error_status: 529,
        error: "overloaded",
        uuid: randomUUID(),
        session_id,
      })
      return [
        ...out,
        retry(1),
        retry(2),
        {
          type: "assistant",
          message: { role: "assistant", content: [{ type: "text", text: "API Error: 529 Overloaded" }] },
          parent_tool_use_id: null,
          error: "overloaded",
          user_message_uuid: stamp,
          uuid: randomUUID(),
          session_id,
        },
        {
          type: "result",
          subtype: "success",
          is_error: true,
          result: "API Error: 529 Overloaded",
          num_turns: 1,
          duration_ms: 1500,
          total_cost_usd: 0,
          usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
          modelUsage: {},
          permission_denials: [],
          user_message_uuid: stamp,
          uuid: randomUUID(),
          session_id,
        },
        lifecycle("completed"),
      ]
    }
    // T1 (M3): a read without asking, then each command and file change asked about first,
    // as Claude Code does: the tool use, the permission request, then the result.
    let stamped = false
    const steps = stepsFor(role, text, mode)
    if (steps.length > 0) emit(out.splice(0))
    const cwd = options.cwd ?? process.cwd()
    for (const [i, step] of steps.entries()) {
      const id = `tw-${i}`
      const [name, input]: [string, Record<string, unknown>] =
        step.kind === "read"
          ? ["Read", { file_path: join(cwd, step.path) }]
          : step.kind === "command"
            ? ["Bash", { command: step.command, description: "T1 step" }]
            : ["Write", { file_path: join(cwd, step.path), content: step.content }]
      emit([
        {
          type: "assistant",
          message: { role: "assistant", content: [{ type: "tool_use", id, name, input }] },
          parent_tool_use_id: null,
          ...(stamped ? {} : { user_message_uuid: stamp }),
          uuid: randomUUID(),
          session_id,
        },
      ])
      stamped = true
      // A null answer means the SDK asks Claude Code's own prompt, which C3Code never does.
      // Like Claude Code 2.1.337: a read, or a command it counts as read-only, runs without
      // asking, unless the flag settings ask about Bash (checked 2026-12-05).
      const askRules = (options.settings as { permissions?: { ask?: Array<string> } } | undefined)?.permissions?.ask
      const readOnly = step.kind === "command" && step.command === "ls" && askRules?.includes("Bash") !== true
      const decision: PermissionResult =
        step.kind === "read" || readOnly
          ? { behavior: "allow" }
          : ((await options.canUseTool!(name, input, {
              signal: abort.signal,
              toolUseID: id,
              requestId: randomUUID(),
              suggestions: [],
            })) ?? { behavior: "deny", message: "fake: no answer" })
      if (decision.behavior === "allow" && step.kind === "command") execSync(step.command, { cwd, stdio: "ignore" })
      if (decision.behavior === "allow" && step.kind === "file") {
        mkdirSync(dirname(join(cwd, step.path)), { recursive: true })
        writeFileSync(join(cwd, step.path), step.content)
      }
      emit([
        {
          type: "user",
          message: {
            role: "user",
            content: [
              decision.behavior === "allow"
                ? { type: "tool_result", tool_use_id: id, content: "ok" }
                : { type: "tool_result", tool_use_id: id, content: decision.message, is_error: true },
            ],
          },
          parent_tool_use_id: null,
          uuid: randomUUID(),
          session_id,
        },
      ])
    }
    const planned = mode === "fake-turn-bash" ? [{ tool: "Bash", args: {} }] : callsFor(role, text, mode)
    const delay = delayFor(role, text, mode)
    if (delay > 0) {
      // As Claude Code does: the turn's start first, then the work.
      emit(out.splice(0))
      await new Promise((done) => setTimeout(done, delay))
    }
    // A tool use, then its result, for each call. The first reply carries the stamp.
    const replies: Array<Record<string, unknown>> = []
    for (const [i, call] of planned.entries()) {
      const name = call.tool === "Bash" ? "Bash" : `mcp__c3code__${call.tool}`
      // As Claude Code 2.1.337 in plan mode (M8 run 4): it asks even about tools whose policy is
      // always_allow, and a denied call does not run.
      const asked =
        call.tool !== "Bash" && options.permissionMode === "plan"
          ? ((await options.canUseTool!(name, call.args, {
              signal: abort.signal,
              toolUseID: `tu-${i}`,
              requestId: randomUUID(),
              suggestions: [],
            })) ?? { behavior: "deny" as const, message: "fake: no answer" })
          : { behavior: "allow" as const }
      if (call.tool !== "Bash" && asked.behavior === "allow") {
        await client?.call(call.tool, { requestId: `fake-${++calls}`, ...call.args })
      }
      replies.push(
        {
          type: "assistant",
          message: { role: "assistant", content: [{ type: "tool_use", id: `tu-${i}`, name, input: {} }] },
          parent_tool_use_id: null,
          uuid: randomUUID(),
          session_id,
        },
        {
          type: "user",
          message: {
            role: "user",
            content: [
              asked.behavior === "allow"
                ? { type: "tool_result", tool_use_id: `tu-${i}`, content: "ok" }
                : { type: "tool_result", tool_use_id: `tu-${i}`, content: asked.message, is_error: true },
            ],
          },
          parent_tool_use_id: null,
          uuid: randomUUID(),
          session_id,
        },
      )
    }
    replies.push({
      type: "assistant",
      message: {
        role: "assistant",
        content: [{ type: "text", text: role === "solo" ? heard(text) : "Done for this turn." }],
      },
      parent_tool_use_id: null,
      uuid: randomUUID(),
      session_id,
    })
    if (!stamped) replies[0] = { ...replies[0], user_message_uuid: stamp }
    // After its last turn, a worker that checks for news on its own: C3Code must refuse it.
    if (mode === "fake-r2-poll" && role === "worker" && planned.some((c) => c.tool === "submit_result"))
      setTimeout(() => void client?.call("ask_lead", { requestId: `fake-${++calls}`, text: "Any news?" }), 300)
    // The SDK's own limits, when the bridge sets them: one model call for each tool use, at $0.02.
    const modelCalls = steps.length + planned.length + 1
    const overTurns = mode === "fake-turn-max-turns" || modelCalls > (options.maxTurns ?? Infinity)
    const overBudget = modelCalls * 0.02 > (options.maxBudgetUsd ?? Infinity)
    out.push(
      ...replies,
      {
        type: "result",
        subtype: overTurns ? "error_max_turns" : overBudget ? "error_max_budget_usd" : "success",
        is_error: overTurns || overBudget,
        num_turns: 2,
        duration_ms: 1200,
        total_cost_usd: 0.012,
        usage: { input_tokens: 900, output_tokens: 80, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
        modelUsage: {},
        permission_denials: [],
        user_message_uuid: stamp,
        uuid: randomUUID(),
        session_id,
      },
      lifecycle("completed"),
    )
    return out
  }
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
      client = makeMcpClient({ url: server.url, token: header.replace(/^Bearer /, ""), version: "2026-07-28" })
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
    // Each message from the bridge is answered in full; the stream ends with the input.
    [Symbol.asyncIterator]: () => {
      const input = prompt[Symbol.asyncIterator]()
      const ready: Array<Record<string, unknown>> = []
      let answering: Promise<void> | null = null
      let wake: (() => void) | null = null
      const add = (items: ReadonlyArray<Record<string, unknown>>) => {
        ready.push(...items)
        wake?.()
      }
      const next = async (): Promise<IteratorResult<Record<string, unknown>>> => {
        for (;;) {
          if (ready.length > 0) return { done: false, value: ready.shift()! }
          if (answering === null) {
            const read = await input.next()
            if (read.done === true) return { done: true, value: undefined }
            answering = answer(read.value, add).then((rest) => {
              answering = null
              add(rest)
            })
          }
          if (ready.length > 0) continue
          await new Promise<void>((done) => (wake = done))
        }
      }
      return { next }
    },
  }
}
