/**
 * Layer rules for apps/server/src (ARCHITECTURE-PLAN.md sections 2 and 5).
 *
 *   L1 domain/     collaboration rules: imports only @c3code/contracts, effect and itself
 *   L2 app/        team store, executor, approvals, git flow
 *   L3 infra/      git runner, processes, shell environment, secrets, security files
 *   L4 runtime/    running agents: chat adapters and bridges, providers
 *   L5 transport/  RPC, HTTP, MCP, security checks
 *
 * A file may import its own layer and the layers below it, never above. main.ts (the
 * assembly root), cli.ts and init.ts may import anything; nothing may import them.
 * replay/ is test tooling that A4 moves into test/.
 *
 * KNOWN lists the violations that existed when the rules were added (step A1). Each
 * later step removes some. The test fails when a new violation appears, and also when
 * a listed one is gone, so the list only ever gets shorter.
 */
import { readdirSync, readFileSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"
import { describe, expect, it } from "vitest"

const SERVER = resolve(import.meta.dirname, "..")
const SRC = join(SERVER, "src")

const LAYERS: Record<string, number> = { domain: 1, app: 2, infra: 3, runtime: 4, transport: 5 }
const ROOT_FILES = new Set(["main.ts", "cli.ts", "init.ts"])
const PROVIDER_NAMES = ["claude", "codex", "dsh", "antigravity"]

/** Violations present when the rules were added; see the header. */
const KNOWN: ReadonlyArray<string> = [
  // A2: app must not reach the MCP transport.
  "imports: app/executor/Supervisor.ts -> transport/http.ts",
  "imports: runtime/runtime.ts -> transport/http.ts",
  // A3 and A5: app reaches agent running directly instead of through ports.
  "imports: app/approvals/answer.ts -> runtime/runtime.ts",
  "imports: app/executor/Supervisor.ts -> runtime/chat/adapters.ts",
  "imports: app/executor/Supervisor.ts -> runtime/launches.ts",
  "imports: app/executor/Supervisor.ts -> runtime/runtime.ts",
  "imports: app/executor/runOutbox.ts -> runtime/launches.ts",
  "imports: app/executor/runOutbox.ts -> runtime/runtime.ts",
  "imports: app/git-flow/checkScope.ts -> runtime/runtime.ts",
  "imports: app/git-flow/gitSteps.ts -> runtime/chat/adapters.ts",
  "imports: app/git-flow/gitSteps.ts -> runtime/launches.ts",
  "imports: app/git-flow/gitSteps.ts -> runtime/runtime.ts",
  // A3: app uses infra directly instead of GitPort and ProcessPort.
  "imports: app/executor/Supervisor.ts -> infra/processes.ts",
  "imports: app/git-flow/checkScope.ts -> infra/git.ts",
  "imports: app/git-flow/gitSteps.ts -> infra/git.ts",
  "imports: app/git-flow/gitSteps.ts -> infra/git/changes.ts",
  "imports: app/git-flow/gitSteps.ts -> infra/git/merge.ts",
  "imports: app/git-flow/gitSteps.ts -> infra/git/record.ts",
  "imports: app/git-flow/gitSteps.ts -> infra/git/repo.ts",
  "imports: app/git-flow/gitSteps.ts -> infra/git/runner.ts",
  "imports: app/git-flow/gitSteps.ts -> infra/processes.ts",
  // A5: provider names belong in runtime/providers.
  'provider name: runtime/chat/realAdapters.ts -> "codex"',
  // A4: replay moves into test/.
  "outside src: replay/player.ts -> sim/mcp.ts",
]

const walk = (dir: string): Array<string> =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : e.name.endsWith(".ts") ? [join(dir, e.name)] : [],
  )

const specifiers = (text: string): Array<string> =>
  [...text.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|^\s*import\s+)["']([^"']+)["']/gm)].map((m) => m[1]!)

/** "domain" | "app" | … for a file under src, "root" for the root files, else its first folder. */
const areaOf = (rel: string): string => (ROOT_FILES.has(rel) ? "root" : rel.split("/")[0]!)

function violations(): Array<string> {
  const found: Array<string> = []
  for (const file of walk(SRC)) {
    const rel = relative(SRC, file)
    const area = areaOf(rel)
    const text = readFileSync(file, "utf8")

    for (const spec of specifiers(text)) {
      if (area === "domain" && !spec.startsWith(".") && spec !== "@c3code/contracts" && !/^effect(\/|$)/.test(spec)) {
        found.push(`core: ${rel} -> ${spec}`)
        continue
      }
      if (!spec.startsWith(".")) continue
      const target = resolve(dirname(file), spec)
      const targetRel = relative(SRC, target)
      if (targetRel.startsWith("..")) {
        const outside = relative(SERVER, target)
        if (/^(test|sim)\//.test(outside)) found.push(`outside src: ${rel} -> ${outside}`)
        continue
      }
      if (area === "domain" && areaOf(targetRel) !== "domain") {
        found.push(`core: ${rel} -> ${targetRel}`)
        continue
      }
      if (area === "root") continue
      const targetArea = areaOf(targetRel)
      if (targetArea === "root" || (targetArea === "replay" && area !== "replay")) {
        found.push(`imports: ${rel} -> ${targetRel}`)
        continue
      }
      const from = LAYERS[area]
      const to = LAYERS[targetArea]
      if (from !== undefined && to !== undefined && to > from) found.push(`imports: ${rel} -> ${targetRel}`)
    }

    if (area !== "root" && !rel.startsWith("runtime/providers/")) {
      const code = text.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "")
      for (const name of PROVIDER_NAMES) {
        if (new RegExp(`["'\`]${name}["'\`]`).test(code)) found.push(`provider name: ${rel} -> "${name}"`)
      }
    }

    if (area !== "root" && /\brun(Promise|PromiseExit)\b/.test(text)) found.push(`runPromise: ${rel}`)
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
      .filter((rel) => !ROOT_FILES.has(rel) && !(areaOf(rel) in LAYERS) && areaOf(rel) !== "replay")
    expect(loose).toEqual([])
  })
})
