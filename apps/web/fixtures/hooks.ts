/** O7: the CLIs' settings, simulated: which have C3Code's hook, and what changing that does. */
import type { HookAction, HookApplied, HookChanges, HookInfo, HookSetup, Provider } from "@c3code/contracts"
import type { Answer } from "../src/data/backend.ts"

const HOME = "/Users/you"
const SCRIPT = `${HOME}/.c3code/agent-hooks/hook.sh`
const FILES: Readonly<Partial<Record<Provider, ReadonlyArray<string>>>> = {
  claude: [`${HOME}/.claude/settings.json`],
  codex: [`${HOME}/.codex/config.toml`, `${HOME}/.codex/hooks.json`],
}

export class MockHooks {
  readonly setup = new Map<Provider, HookSetup>([
    ["claude", "not-installed"],
    ["codex", "installed"],
  ])
  /** Why the next change is refused, as when the user edits a file after looking. */
  refuse: string | null = null
  /** Copies the next removal leaves. */
  kept: ReadonlyArray<string> = []
  #edits = 0

  list(): ReadonlyArray<HookInfo> {
    return [...this.setup].map(([provider, setup]) => ({ provider, setup, file: FILES[provider]!.at(-1)! }))
  }

  plan(provider: Provider, action: HookAction): Answer<HookChanges> {
    const setup = this.setup.get(provider)
    if (setup === undefined) return { ok: false, reason: "this agent does not run in a terminal here" }
    if (setup === "unreadable") return { ok: false, reason: `${FILES[provider]!.at(-1)} is not valid JSON` }
    const nothing = action === "install" ? setup === "installed" : setup === "not-installed"
    const changed = FILES[provider]!.map((path) => ({
      path,
      change: "changed" as const,
      copy: action === "install" ? `${path}.pre-c3code` : null,
    }))
    const last = [...this.setup.values()].filter((s) => s !== "not-installed").length === (action === "install" ? 0 : 1)
    const script = {
      path: SCRIPT,
      change: action === "install" ? ("created" as const) : ("removed" as const),
      copy: null,
    }
    return {
      ok: true,
      result: {
        provider,
        action,
        files: nothing ? [] : [...changed, ...(last ? [script] : [])],
        events: ["SessionStart", "PermissionRequest", "Stop"],
        seen: String(this.#edits),
      },
    }
  }

  apply({ provider, action, seen }: HookChanges): Answer<HookApplied> {
    const reason =
      this.refuse ??
      (seen === String(this.#edits) ? null : "the settings changed since you looked; look at the files again")
    this.refuse = null
    if (reason !== null) return { ok: false, reason }
    this.#edits++
    this.setup.set(provider, action === "install" ? "installed" : "not-installed")
    const { kept } = this
    this.kept = []
    return { ok: true, result: { info: this.list().find((h) => h.provider === provider)!, kept } }
  }
}
