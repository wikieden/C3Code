/**
 * Which programs an ACP launch may run (r0/acp.ts `only-expected-programs`), and dsh's bundled
 * ripgrep (r0/acpAgents.ts `dshRipgrep`): R2 run 1 saw dsh's `glob` start it (M4-R1-REPORT 19).
 */
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { evaluateAcp, type ObservedAcp } from "../r0/acp.ts"
import { dshRipgrep } from "../r0/acpAgents.ts"

const dirs: Array<string> = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const AGENT = "/opt/dsh/node"
const RG = "/opt/dsh/node_modules/@vscode/ripgrep-darwin-arm64/bin/rg"

const seen = (processes: ObservedAcp["processes"], helpers: ReadonlyArray<string>): ObservedAcp => ({
  provider: "dsh",
  agentInfo: { name: "dsh", version: "0" },
  lead: null,
  events: [],
  bridge: null,
  processes,
  allowedPrograms: ["/bin/bridge-node", AGENT, ...helpers],
  agentPrograms: [AGENT],
  files: { files: 0, found: [], unreadable: [] },
  userFolders: [],
  sharedFolders: [],
  finalCheck: "exited",
})

const proc = (pid: number, program: string, inEnv: ReadonlyArray<string> = []) => ({
  pid,
  program,
  inArgs: [],
  inEnv,
  readable: true,
  forwarder: false,
})

const checkOf = (s: ObservedAcp, id: string) => evaluateAcp(s).find((c) => c.id === id)!

describe("helper programs of an ACP agent", () => {
  it("allows the agent's bundled ripgrep once it is listed, and not before", () => {
    const processes = [proc(1, AGENT, ["cli-credential"]), proc(2, RG)]
    expect(checkOf(seen(processes, []), "only-expected-programs").ok).toBe(false)
    expect(checkOf(seen(processes, [RG]), "only-expected-programs").ok).toBe(true)
    expect(checkOf(seen(processes, [RG]), "no-secrets-in-processes").ok).toBe(true)
  })

  it("a helper may not hold the agent's key, unlike the agent itself", () => {
    const check = checkOf(
      seen([proc(1, AGENT, ["cli-credential"]), proc(2, RG, ["cli-credential"])], [RG]),
      "no-secrets-in-processes",
    )
    expect(check.ok).toBe(false)
    expect(check.detail).toContain(`pid 2 (${RG}): cli-credential in environment`)
  })

  it("finds ripgrep inside dsh's own package, and nothing when it is missing", () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "acp-programs-")))
    dirs.push(dir)
    const binJs = join(dir, "dsh", "lib", "bin.js")
    mkdirSync(join(dir, "dsh", "lib"), { recursive: true })
    writeFileSync(binJs, "")
    expect(dshRipgrep(binJs)).toEqual([])
    const rg = join(dir, "dsh", "node_modules", "@vscode", "ripgrep-darwin-arm64", "bin", "rg")
    mkdirSync(join(rg, ".."), { recursive: true })
    writeFileSync(rg, "")
    chmodSync(rg, 0o755)
    // The wrapper package has no bin/rg of its own; only the platform package counts.
    mkdirSync(join(dir, "dsh", "node_modules", "@vscode", "ripgrep", "lib"), { recursive: true })
    expect(dshRipgrep(binJs)).toEqual([rg])
  })
})
