/**
 * The providers C3Code knows (step A5): for each, its adapter in the chat runtime, what it
 * declares it can do, and what must hold before it starts. This folder is the only place
 * that names a provider; the rules and the executor read the declared capabilities.
 *
 * Declarations follow ARCHITECTURE-PLAN.md 2.1 rule 4: only what the provider really does in
 * this runtime, and every check here is passive (it reads files and versions; it never
 * starts an MCP server, runs a hook or signs in).
 */
import type { Capabilities, NoticeId, Provider } from "@c3code/contracts"
import { acp } from "../chat/acpAdapter.ts"
import { type Adapter, type AdapterOptions, simA, simB } from "../chat/adapters.ts"
import { claude, codex } from "../chat/realAdapters.ts"
import type { TerminalProgram } from "../terminal/program.ts"
import { CLAUDE_CAPABILITIES, CLAUDE_TERMINAL } from "./claude.ts"
import { CODEX_CAPABILITIES, CODEX_TERMINAL } from "./codex.ts"
import { checkDshProgram, DSH_CAPABILITIES } from "./dsh.ts"

/**
 * The simulated agents can be every role and resume their sessions. sim-a puts the note in
 * a declined reply, like Claude; sim-b cannot, like Codex.
 */
const simCapabilities = (denyNoteInReply: boolean): Capabilities => ({
  resumesSession: true,
  midTurnMessages: "unused",
  approvalKinds: ["command", "file-change"],
  denyNoteInReply,
  gateStrength: "full",
  roles: ["lead", "worker", "reviewer", "solo"],
})

/**
 * Each provider's adapter and what it declares. This is the only table keyed by provider
 * name; the rules and the supervisor read the declared capabilities, never the name.
 */
export interface AdapterEntry {
  readonly make: (options: AdapterOptions) => Adapter
  readonly capabilities: Capabilities
  /** How long a stop waits for the bridge to close its agent before signalling its processes. */
  readonly closeGraceMs: number
  /** Why this program must not be started, or null. Checked before every launch. */
  readonly preflight?: (program: ProgramConfig) => string | null
  /**
   * M7: what the user must be told before it starts, as fixed codes (contracts NoticeId).
   * Claude and Codex declare none: a subagent's message is refused as a forbidden action
   * (realAdapters.ts), and Codex runs with `multi_agent = false` (agents/codexConfig.ts).
   */
  readonly notices: ReadonlyArray<NoticeId>
  /** O3: how it runs in a terminal, for providers that can. Claude and Codex first (decision C). */
  readonly terminal?: TerminalProgram
  /** For tests: listed for the user only when the config names it. */
  readonly simulated?: true
}

export interface ProgramConfig {
  readonly command: string
  readonly args: ReadonlyArray<string>
}

export const ADAPTERS: Readonly<Record<Provider, AdapterEntry>> = {
  "sim-a": { make: simA, capabilities: simCapabilities(true), closeGraceMs: 0, notices: [], simulated: true },
  "sim-b": { make: simB, capabilities: simCapabilities(false), closeGraceMs: 0, notices: [], simulated: true },
  claude: { make: claude, capabilities: CLAUDE_CAPABILITIES, closeGraceMs: 0, notices: [], terminal: CLAUDE_TERMINAL },
  // Codex deletes its MCP session as it closes; its credential must still work until then.
  codex: {
    make: codex,
    capabilities: CODEX_CAPABILITIES,
    closeGraceMs: 5_000,
    notices: [],
    terminal: CODEX_TERMINAL,
  },
  // The ACP bridge cancels the prompt, closes the session and ends dsh (up to a few seconds).
  // M4 plan 2: its sandbox does not limit the network, it asks before every command and
  // write, and what it sends goes to DeepSeek.
  dsh: {
    make: acp,
    capabilities: DSH_CAPABILITIES,
    closeGraceMs: 10_000,
    preflight: checkDshProgram,
    notices: ["cooperative-gate", "network-not-sandboxed", "every-action-asks", "content-to-deepseek"],
  },
}

/** The providers the user is shown: every real one, and a simulated one only when it is configured. */
export const listedProviders = (configured: ReadonlyArray<string>): ReadonlyArray<Provider> =>
  (Object.keys(ADAPTERS) as ReadonlyArray<Provider>).filter(
    (provider) => ADAPTERS[provider].simulated !== true || configured.includes(provider),
  )

/**
 * M7: why a provider cannot be used, as a fixed code, or null. A preflight refusal about
 * the program's own version is "wrong-version"; any other is a missing safeguard.
 */
export const unavailableReason = (
  provider: Provider,
  program: ProgramConfig | undefined,
): "not-configured" | "safeguard-missing" | "wrong-version" | null => {
  if (program === undefined) return "not-configured"
  const refused = ADAPTERS[provider].preflight?.(program) ?? null
  if (refused === null) return null
  return /^dsh \S+ is not the tested version/.test(refused) ? "wrong-version" : "safeguard-missing"
}

export const makeAdapter = (provider: Provider, options: AdapterOptions = { access: "none" }): Adapter =>
  ADAPTERS[provider].make(options)

/**
 * The capabilities `decide` uses. A test may override a provider's, to show that behavior
 * follows the declaration and not the name.
 */
export const capabilitiesOf =
  (overrides: Readonly<Partial<Record<Provider, Capabilities>>> = {}) =>
  (provider: Provider): Capabilities =>
    overrides[provider] ?? ADAPTERS[provider].capabilities
