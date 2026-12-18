/**
 * What the simulated backend says each provider declares. The capabilities are copied from
 * M5's adapters (`apps/server/src/runtime/chat/realAdapters.ts`, `acpAdapter.ts`, `adapters.ts`); a test
 * against the real server compares them with `ListProviders` (test/server.test.ts).
 */
import type { Capabilities, Provider, ProviderInfo } from "@c3code/contracts"

const full = (denyNoteInReply: boolean): Capabilities => ({
  resumesSession: false,
  midTurnMessages: "unused",
  approvalKinds: ["command", "file-change"],
  denyNoteInReply,
  gateStrength: "full",
  roles: ["lead", "worker", "reviewer"],
})

const sim = (denyNoteInReply: boolean): Capabilities => ({ ...full(denyNoteInReply), resumesSession: true })

export const CAPABILITIES: Readonly<Record<Provider, Capabilities>> = {
  "sim-a": sim(true),
  "sim-b": sim(false),
  claude: full(true),
  codex: full(false),
  dsh: {
    resumesSession: false,
    midTurnMessages: "unsupported",
    approvalKinds: ["command", "file-change", "tool"],
    denyNoteInReply: false,
    gateStrength: "cooperative",
    roles: ["worker"],
  },
}

export const PROVIDERS: ReadonlyArray<ProviderInfo> = [
  {
    provider: "claude",
    capabilities: CAPABILITIES.claude,
    available: true,
    notices: [],
    unavailableReason: null,
    terminal: false,
  },
  {
    provider: "codex",
    capabilities: CAPABILITIES.codex,
    available: true,
    notices: [],
    unavailableReason: null,
    terminal: false,
  },
  {
    provider: "dsh",
    capabilities: CAPABILITIES.dsh,
    available: true,
    notices: ["cooperative-gate", "network-not-sandboxed", "every-action-asks", "content-to-deepseek"],
    unavailableReason: null,
    terminal: false,
  },
  {
    provider: "sim-a",
    capabilities: CAPABILITIES["sim-a"],
    available: false,
    notices: [],
    unavailableReason: "not-configured",
    terminal: false,
  },
  {
    provider: "sim-b",
    capabilities: CAPABILITIES["sim-b"],
    available: false,
    notices: [],
    unavailableReason: "not-configured",
    terminal: false,
  },
]
