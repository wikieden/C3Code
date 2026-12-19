/**
 * Layer rules for packages/core, apps/server/src and apps/cli/src (ARCHITECTURE-PLAN.md sections 2 and 5).
 *
 *   L1 packages/core   collaboration rules: imports only @c3code/contracts, effect and itself
 *   L2 app/        team store, executor, approvals, git flow
 *   L3 infra/      git runner, processes, shell environment, secrets, security files
 *   L4 runtime/    running agents: chat adapters and bridges, providers
 *   L5 transport/  RPC, HTTP, MCP, security checks
 *
 * A file may import its own layer and the layers below it, never above. main.ts (the
 * assembly root), setup.ts (what the user's command gets) and endTerminals.ts (what the desktop
 * app runs when it quits) may import anything; nothing in src may import them. Every layer may import @c3code/core (L1).
 *
 * apps/cli, the user's command (O5-4), is a client: from this repository it imports only
 * @c3code/contracts, @c3code/server/setup and itself, and the server never imports it.
 *
 * KNOWN listed the violations that existed when the rules were added (step A1); steps
 * A2 to A5 removed them all. The test fails when a new violation appears, and also when a
 * listed one is gone, so the list only ever gets shorter.
 */
import { readdirSync, readFileSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"
import { describe, expect, it } from "vitest"

const SERVER = resolve(import.meta.dirname, "..")
const SRC = join(SERVER, "src")
const CORE = resolve(SERVER, "../../packages/core/src")
const CLI = resolve(SERVER, "../cli/src")

const LAYERS: Record<string, number> = { app: 2, infra: 3, runtime: 4, transport: 5 }
const ROOT_FILES = new Set(["main.ts", "setup.ts", "endTerminals.ts"])
const PROVIDER_NAMES = ["claude", "codex", "dsh", "antigravity"]

/** Violations still allowed; see the header. Empty since step A5. */
const KNOWN: ReadonlyArray<string> = []

const walk = (dir: string): Array<string> =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : e.name.endsWith(".ts") ? [join(dir, e.name)] : [],
  )

const specifiers = (text: string): Array<string> =>
  [...text.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|^\s*import\s+)["']([^"']+)["']/gm)].map((m) => m[1]!)

/** "app" | "infra" | … for a file under src, "root" for the root files, else its first folder. */
const areaOf = (rel: string): string => (ROOT_FILES.has(rel) ? "root" : rel.split("/")[0]!)

/** Rules every layer keeps: no agent names outside runtime/providers, runPromise only at the edge. */
const common = (found: Array<string>, rel: string, text: string, root: boolean) => {
  if (!root && !rel.startsWith("runtime/providers/")) {
    const code = text.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "")
    for (const name of PROVIDER_NAMES) {
      if (new RegExp(`["'\`]${name}["'\`]`).test(code)) found.push(`provider name: ${rel} -> "${name}"`)
    }
  }
  if (!root && /\brun(Promise|PromiseExit)\b/.test(text)) found.push(`runPromise: ${rel}`)
}

function violations(): Array<string> {
  const found: Array<string> = []
  // L1: only contracts, effect and core itself.
  for (const file of walk(CORE)) {
    const rel = `core/${relative(CORE, file)}`
    const text = readFileSync(file, "utf8")
    for (const spec of specifiers(text)) {
      if (spec.startsWith(".")) {
        const target = relative(CORE, resolve(dirname(file), spec))
        if (target.startsWith("..")) found.push(`core: ${rel} -> ${target}`)
      } else if (spec !== "@c3code/contracts" && !/^effect(\/|$)/.test(spec)) found.push(`core: ${rel} -> ${spec}`)
    }
    common(found, rel, text, false)
  }
  // The user's command: the server only through its setup export.
  for (const file of walk(CLI)) {
    const rel = `cli/${relative(CLI, file)}`
    for (const spec of specifiers(readFileSync(file, "utf8"))) {
      const outside = spec.startsWith(".")
        ? relative(CLI, resolve(dirname(file), spec)).startsWith("..")
        : spec.startsWith("@c3code/") && spec !== "@c3code/contracts" && spec !== "@c3code/server/setup"
      if (outside) found.push(`cli: ${rel} -> ${spec}`)
    }
  }
  for (const file of walk(SRC)) {
    const rel = relative(SRC, file)
    const area = areaOf(rel)
    const text = readFileSync(file, "utf8")

    for (const spec of specifiers(text)) {
      if (spec.startsWith("@c3code/cli")) found.push(`imports: ${rel} -> ${spec}`)
      if (!spec.startsWith(".")) continue
      const target = resolve(dirname(file), spec)
      const targetRel = relative(SRC, target)
      if (targetRel.startsWith("..")) {
        const outside = relative(SERVER, target)
        if (/^(test|sim|\.\.\/cli)\//.test(outside)) found.push(`outside src: ${rel} -> ${outside}`)
        continue
      }
      if (area === "root") continue
      const targetArea = areaOf(targetRel)
      if (targetArea === "root") {
        found.push(`imports: ${rel} -> ${targetRel}`)
        continue
      }
      const from = LAYERS[area]
      const to = LAYERS[targetArea]
      if (from !== undefined && to !== undefined && to > from) found.push(`imports: ${rel} -> ${targetRel}`)
    }

    common(found, rel, text, area === "root")
  }
  return found.toSorted()
}

describe("server layers (ARCHITECTURE-PLAN.md section 5)", () => {
  it("has exactly the known violations", () => {
    const now = violations()
    const added = now.filter((v) => !KNOWN.includes(v))
    const gone = KNOWN.filter((v) => !now.includes(v))
    expect({ added, gone }, "fix the added ones; delete the gone ones from KNOWN").toEqual({ added: [], gone: [] })
  })

  it("puts every src file in a layer", () => {
    const loose = walk(SRC)
      .map((f) => relative(SRC, f))
      .filter((rel) => !ROOT_FILES.has(rel) && !(areaOf(rel) in LAYERS))
    expect(loose).toEqual([])
  })
})
