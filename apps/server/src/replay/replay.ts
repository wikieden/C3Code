/**
 * Replays (M5 plan 2.7). A replay file holds one launch of one agent, in order:
 *
 *   { "to": <line> }                        a line C3Code (or the ACP bridge) must send next
 *   { "from": <line> }                      a line the agent sends
 *   { "call": { tool, params }, "result": <result> }   a call the agent makes to C3Code's MCP
 *
 * Values that differ between runs are placeholders: `{{name}}` (an id, bound the first time
 * it is seen), `{{cwd}}` and `{{realcwd}}` (the agent's folder), `{{mcpUrl}}`, and
 * `[REDACTED]` (a secret removed when it was saved, which matches any text).
 *
 * This file is shared by the recorder (test/replays/record.ts) and the player (player.ts).
 */

export type Json = null | boolean | number | string | ReadonlyArray<Json> | { readonly [key: string]: Json }

export type Step =
  | { readonly to: Json }
  | { readonly from: Json }
  | { readonly call: { readonly tool: string; readonly params: Json }; readonly result: Json }

export interface Header {
  readonly replay: 1
  /** "rebuilt, not recorded": made from simulated agents (M5 decision 2, option A). */
  readonly label: string
  readonly provider: string
  readonly agentId: string
  /** 1 for the agent's first launch. */
  readonly launch: number
  /** "bridge": the lines between C3Code and a bridge. "acp": between the ACP bridge and the agent. */
  readonly level: "bridge" | "acp"
}

export const REDACTED = "[REDACTED]"
const PLACEHOLDER = /\{\{([A-Za-z0-9_]+)\}\}|\[REDACTED\]/g
export const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g
export const MCP_URL = /http:\/\/127\.0\.0\.1:\d+\/mcp/g

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

export interface Difference {
  readonly path: string
  readonly expected: Json
  readonly actual: Json
}

/**
 * Compares a recorded value with the actual one, binding placeholders seen for the first
 * time. Returns the first difference, or null.
 */
export const match = (expected: Json, actual: Json, bound: Map<string, string>, path = "$"): Difference | null => {
  const differ = { path, expected, actual }
  if (typeof expected === "string") {
    if (typeof actual !== "string") return differ
    const names: Array<string> = []
    let pattern = ""
    let last = 0
    for (const found of expected.matchAll(PLACEHOLDER)) {
      pattern += escape(expected.slice(last, found.index))
      const name = found[1]
      if (name === undefined) pattern += "[\\s\\S]*?"
      else if (bound.has(name)) pattern += escape(bound.get(name)!)
      else if (names.includes(name)) pattern += `\\k<${name}>`
      else {
        names.push(name)
        pattern += `(?<${name}>[\\s\\S]*?)`
      }
      last = found.index + found[0].length
    }
    if (last === 0) return expected === actual ? null : differ
    const result = new RegExp(`^${pattern}${escape(expected.slice(last))}$`).exec(actual)
    if (result === null) return differ
    for (const name of names) bound.set(name, result.groups![name]!)
    return null
  }
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual) || actual.length !== expected.length) return differ
    for (let i = 0; i < expected.length; i++) {
      const found = match(expected[i]!, actual[i]!, bound, `${path}[${i}]`)
      if (found !== null) return found
    }
    return null
  }
  if (expected !== null && typeof expected === "object") {
    if (actual === null || typeof actual !== "object" || Array.isArray(actual)) return differ
    const keys = Object.keys(expected).toSorted()
    const actualKeys = Object.keys(actual).toSorted()
    if (JSON.stringify(keys) !== JSON.stringify(actualKeys)) {
      return { path: `${path} (keys)`, expected: keys, actual: actualKeys }
    }
    for (const key of keys) {
      const found = match(
        (expected as Record<string, Json>)[key]!,
        (actual as Record<string, Json>)[key]!,
        bound,
        `${path}.${key}`,
      )
      if (found !== null) return found
    }
    return null
  }
  return expected === actual ? null : differ
}

/** Puts bound values in place of placeholders; `fresh` makes a value for an unbound one. */
export const fill = (value: Json, bound: Map<string, string>, fresh: (name: string) => string): Json => {
  if (typeof value === "string") {
    return value.replace(PLACEHOLDER, (whole, name: string | undefined) => {
      if (name === undefined) return whole
      if (!bound.has(name)) bound.set(name, fresh(name))
      return bound.get(name)!
    })
  }
  if (Array.isArray(value)) return value.map((v) => fill(v, bound, fresh))
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fill(v, bound, fresh)]))
  }
  return value
}
