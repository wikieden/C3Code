/**
 * Raw agent messages (decoding rule 2): kept as received, after secrets are removed, and
 * before C3Code decodes them. They are the record of what C3Code acted on, and the source
 * for recording replays (M5 plan 2.7): later real runs record themselves.
 */

/**
 * from-agent: a line the bridge sent to C3Code. to-agent: a line C3Code sent to the bridge.
 * mcp-call / mcp-result: a tool call the agent made to C3Code's MCP server, and the reply.
 * command-call / command-result (O5): the same, made with the `c3code` command in a terminal.
 */
export type Direction = "from-agent" | "to-agent" | "mcp-call" | "mcp-result" | "command-call" | "command-result"

export interface RawEntry {
  readonly teamId: string
  readonly agentId: string
  readonly launchId: string
  readonly direction: Direction
  readonly at: string
  readonly text: string
}

export const REDACTED = "[REDACTED]"

/**
 * Shapes of credentials that are removed even when C3Code did not hand them out: API keys
 * and bearer tokens an agent might print. Known secrets (this launch's credential, the
 * user's session, configured API keys) are removed by value first.
 */
const PATTERNS: ReadonlyArray<RegExp> = [
  /\bsk-[A-Za-z0-9_-]{20,}/g,
  /\bBearer\s+[A-Za-z0-9._~+/-]{20,}=*/g,
  /\b(?:ghp|gho|ghu|ghs|github_pat)_[A-Za-z0-9_]{20,}/g,
  /\bAIza[0-9A-Za-z_-]{30,}/g,
]

/**
 * Removes secrets and says where: each entry is the offset in the returned text where a
 * `[REDACTED]` marker begins. Secrets shorter than 8 characters are ignored, because they
 * would match ordinary text.
 */
export const redactRaw = (
  text: string,
  secrets: ReadonlyArray<string>,
): { readonly text: string; readonly redactions: ReadonlyArray<number> } => {
  let out = text
  for (const secret of secrets) if (secret.length >= 8) out = out.split(secret).join(REDACTED)
  for (const pattern of PATTERNS) out = out.replace(pattern, REDACTED)
  const redactions: Array<number> = []
  for (let at = out.indexOf(REDACTED); at !== -1; at = out.indexOf(REDACTED, at + REDACTED.length)) {
    redactions.push(at)
  }
  return { text: out, redactions }
}

/** Removes known secrets from any text that is logged or saved, such as an approval request. */
export const hide = (text: string, secrets: ReadonlyArray<string>) => redactRaw(text, secrets).text
