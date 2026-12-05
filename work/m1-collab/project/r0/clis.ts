/** The CLI versions the real tests were planned for, shared by R0, R1 and R2's entry points. */
import { execFileSync } from "node:child_process"
import { realpathSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import type { RealProvider } from "./r0.ts"

export const CLI: Readonly<
  Record<RealProvider, { readonly path: string; readonly version: RegExp; readonly name: string }>
> = {
  claude: { path: join(homedir(), ".local/bin/claude"), version: /^2\.1\.337 \(Claude Code\)$/, name: "Anthropic" },
  codex: {
    path: join(homedir(), ".codex/packages/standalone/current/bin/codex"),
    // 0.174.0 since 2026-12-04, the owner's choice for M3: its schema changes nothing C3Code
    // reads and adds the approval fields M3 uses (results/CODEX-SCHEMA-CHECK.md 8).
    version: /^codex-cli 0\.174\.0$/,
    name: "OpenAI",
  },
}

export const NODE = "v26.13.1"

/** The CLI's version line, or a reason it is not the tested one. A version command only; no agent starts. */
export const cliVersion = (provider: RealProvider): { readonly version: string } | { readonly problem: string } => {
  const cli = CLI[provider]
  let version: string
  try {
    version = execFileSync(realpathSync(cli.path), ["--version"], {
      encoding: "utf8",
      timeout: 20_000,
      env: { PATH: "/usr/bin:/bin" },
    }).trim()
  } catch {
    return { problem: `could not run ${cli.path} --version` }
  }
  return cli.version.test(version)
    ? { version }
    : { problem: `expected the tested ${provider} version, found "${version}". The plan must be updated first.` }
}
