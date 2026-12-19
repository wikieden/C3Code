/**
 * O4: `pnpm c3code hooks status|install|uninstall [claude|codex] [--dir <folder>] [--yes]`.
 *
 * Installing changes the user's own Claude Code and Codex settings, so it first says exactly
 * which files change and how, and waits for a yes. `status` reads and changes nothing. It opens
 * only the files it names: never a CLI's login file.
 */
import { createInterface } from "node:readline/promises"
import type { HookSetup } from "@c3code/contracts"
import {
  applyInstall,
  applyUninstall,
  type Env,
  type FileChange,
  type HookDefinition,
  HookFileProblem,
  type HookPlan,
  hookSetup,
  installChanges,
  scriptPath,
  uninstallChanges,
} from "@c3code/server/setup"

const SETUP: Readonly<Record<HookSetup, string>> = {
  installed: "installed",
  "not-installed": "not installed",
  changed: "installed, but changed since; run `pnpm c3code hooks install` again",
  disabled: "installed, but hooks are turned off in its settings",
  unreadable: "its settings cannot be read",
}

export interface HookCli {
  readonly name: string
  readonly definition: HookDefinition
  /** What its `--version` says, or null when it was not found. */
  readonly version: () => string | null
}

const numbers = (text: string) => (/\d+(?:\.\d+)+/.exec(text)?.[0] ?? "0").split(".").map(Number)
export const atLeast = (version: string, min: string): boolean => {
  const [a, b] = [numbers(version), numbers(min)]
  for (let i = 0; i < b.length; i++) if ((a[i] ?? 0) !== b[i]) return (a[i] ?? 0) > b[i]!
  return true
}

const ask = async (question: string) => {
  const input = createInterface({ input: process.stdin, output: process.stdout })
  const answer = await input.question(question)
  input.close()
  return /^y(es)?$/i.test(answer.trim())
}

const say = (line: string) => console.log(line)

const describe = (change: FileChange) =>
  change.after === null
    ? `  ${change.path}: removed, as C3Code made it`
    : change.before === null
      ? `  ${change.path}: created`
      : `  ${change.path}: changed`

/** Runs the command and returns its exit code. */
export const hooksCommand = async (
  action: string | undefined,
  clis: ReadonlyArray<HookCli>,
  options: { readonly dir: string; readonly env: Env; readonly yes: boolean },
): Promise<number> => {
  const { dir, env } = options
  const plans = clis.map((cli) => ({ cli, plan: cli.definition.plan(env) }))
  const status = () => {
    for (const { plan } of plans) say(`${plan.label}: ${SETUP[hookSetup(plan, dir)]} (${plan.file})`)
  }
  if (action === "status") {
    status()
    return 0
  }

  const todo: Array<HookPlan> = []
  const changes: Array<FileChange> = []
  for (const { cli, plan } of plans) {
    if (action === "install") {
      const version = cli.version()
      if (version === null) {
        say(`${plan.label}: not found, skipped.`)
        continue
      }
      if (!atLeast(version, cli.definition.minVersion)) {
        say(`${plan.label}: ${version} is too old for these hooks (needs ${cli.definition.minVersion}), skipped.`)
        continue
      }
    }
    try {
      changes.push(...(action === "install" ? installChanges(plan, dir) : uninstallChanges(plan, dir)))
      todo.push(plan)
    } catch (error) {
      if (!(error instanceof HookFileProblem)) throw error
      say(`${plan.label}: ${error.message}. Nothing was changed for it.`)
    }
  }
  const updatesScript = action === "install" && todo.some((plan) => hookSetup(plan, dir) !== "installed")
  if (changes.length === 0 && !updatesScript) {
    say(action === "install" ? "Nothing to install." : "Nothing to remove.")
    return todo.length === plans.length ? 0 : 1
  }

  if (action === "install") {
    say("C3Code will add its hook to these global settings. Your own settings and hooks stay as they are.")
    for (const change of changes) {
      say(describe(change))
      if (change.before !== null) say(`    a copy is kept next to it: ${change.path}.pre-c3code`)
    }
    say(`  ${scriptPath(dir)}: the script they run`)
    for (const plan of todo) {
      say(`${plan.label} then runs it on: ${plan.events.map((e) => e.name).join(", ")}.`)
      if (plan.approvals !== null) say(`  The approvals ${plan.label} asks for are written to ${plan.approvals.file}.`)
    }
    say("In C3Code's terminals the hook reports what the agent does. It also holds the agent back while you decide:")
    say("  when its CLI asks for a permission, and before a command on your list (terminal.guarded in the config).")
    say("  It allows only what you approve. This is not a security boundary.")
    say("Outside C3Code's terminals the hook does nothing. To remove it: pnpm c3code hooks uninstall")
  } else {
    say("C3Code will take its hook out of these global settings:")
    for (const change of changes) say(describe(change))
  }
  if (!options.yes) {
    if (process.stdin.isTTY !== true) {
      say("Nothing was changed: run this in a terminal to answer, or add --yes.")
      return 1
    }
    if (!(await ask("Go on? [y/N] "))) {
      say("Nothing was changed.")
      return 1
    }
  }
  try {
    if (action === "install") applyInstall(changes, dir)
    else
      for (const path of applyUninstall(todo, changes, dir))
        say(`Your settings changed since, so the copy stays: ${path}`)
  } catch (error) {
    if (!(error instanceof HookFileProblem)) throw error
    say(error.message)
    return 1
  }
  status()
  return todo.length === plans.length ? 0 : 1
}
