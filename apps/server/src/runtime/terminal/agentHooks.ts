/**
 * O7: installs and removes C3Code's hook from the interface, with the same installer as
 * `pnpm c3code hooks` (infra/hooks/install.ts) and in the settings the CLIs started here use.
 * Nothing is written that the user was not shown: `apply` works the changes out again and
 * refuses when they are no longer the ones `plan` gave.
 */
import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Semaphore from "effect/Semaphore"
import { type HookAction, type HookFileChange, type HookInfo, type Provider, Rejected } from "@c3code/contracts"
import { AgentHooks } from "../../app/services.ts"
import {
  applyInstall,
  applyUninstall,
  copyOf,
  type FileChange,
  HookFileProblem,
  type HookPlan,
  hookSetup,
  installChanges,
  scriptChange,
  scriptPath,
  uninstallChanges,
} from "../../infra/hooks/install.ts"
import { ADAPTERS } from "../providers/index.ts"
import { atLeast } from "../providers/tested.ts"
import { cliEnv, type TerminalRuntimeOptions } from "./runtime.ts"

/** Asks a CLI for its version, in the environment it is started with. Null when it does not say. */
const versionOf = (
  program: { readonly command: string; readonly args?: ReadonlyArray<string> | undefined },
  env: Readonly<Record<string, string>>,
) =>
  new Promise<string | null>((resolve) => {
    execFile(program.command, [...(program.args ?? []), "--version"], { env, timeout: 20_000 }, (error, stdout) =>
      resolve(error === null ? stdout.trim() : null),
    )
  })

/** Names one set of changes, with what is in the files now. */
const seenOf = (provider: Provider, action: HookAction, changes: ReadonlyArray<FileChange>, script: unknown) =>
  createHash("sha256")
    .update(JSON.stringify([provider, action, changes, script]))
    .digest("hex")

const LAUNCH = "{launch}"

export const layer = (options: Pick<TerminalRuntimeOptions, "programs" | "home" | "baseEnv" | "providerEnv">) =>
  Layer.effect(
    AgentHooks,
    Effect.gen(function* () {
      const { home: dir } = options
      const writing = yield* Semaphore.make(1)

      /** What C3Code can install for this provider, or null: no program here, or settings made new for each launch. */
      const cliOf = (provider: Provider) => {
        const program = options.programs[provider]
        const definition = ADAPTERS[provider].terminal?.hooks
        if (program === undefined || definition === undefined) return null
        const env = cliEnv(options, provider, LAUNCH)
        const plan = definition.plan(env)
        return plan.file.includes(LAUNCH) ? null : { program, definition, env, plan }
      }

      const infoOf = (provider: Provider, plan: HookPlan): HookInfo => ({
        provider,
        setup: hookSetup(plan, dir),
        file: plan.file,
      })

      const changesOf = Effect.fnUntraced(function* (provider: Provider, action: HookAction) {
        const cli = cliOf(provider)
        if (cli === null) return yield* new Rejected({ reason: "this agent does not run in a terminal here" })
        const { plan, definition } = cli
        if (action === "install") {
          const version = yield* Effect.promise(() => versionOf(cli.program, cli.env))
          if (version === null) return yield* new Rejected({ reason: `${plan.label} did not tell its version` })
          if (!atLeast(version, definition.minVersion)) {
            const reason = `${plan.label} ${version} is too old for these hooks (needs ${definition.minVersion})`
            return yield* new Rejected({ reason })
          }
        }
        return yield* Effect.try({
          try: () => {
            const changes = action === "install" ? installChanges(plan, dir) : uninstallChanges(plan, dir)
            const script = scriptChange(action, [plan], dir)
            return { plan, changes, script }
          },
          catch: rejected,
        })
      })

      return {
        list: Effect.sync(() =>
          (Object.keys(ADAPTERS) as ReadonlyArray<Provider>).flatMap((provider) => {
            const cli = cliOf(provider)
            return cli === null ? [] : [infoOf(provider, cli.plan)]
          }),
        ),
        plan: Effect.fn("AgentHooks.plan")(function* (provider, action) {
          const { plan, changes, script } = yield* changesOf(provider, action)
          const files: Array<HookFileChange> = changes.map((c) => ({
            path: c.path,
            change: c.after === null ? "removed" : c.before === null ? "created" : "changed",
            copy: action === "install" ? copyOf(c, dir) : null,
          }))
          if (script !== null) files.push({ path: scriptPath(dir), change: script, copy: null })
          return {
            provider,
            action,
            files,
            events: plan.events.map((e) => e.name),
            seen: seenOf(provider, action, changes, script),
          }
        }),
        apply: (provider, action, seen) =>
          Effect.gen(function* () {
            const { plan, changes, script } = yield* changesOf(provider, action)
            if (seenOf(provider, action, changes, script) !== seen)
              return yield* new Rejected({ reason: "the settings changed since you looked; look at the files again" })
            const kept = yield* Effect.try({
              try: () => {
                if (action === "uninstall") return applyUninstall([plan], changes, dir)
                applyInstall(changes, dir)
                return []
              },
              catch: rejected,
            })
            return { info: infoOf(provider, plan), kept }
          }).pipe(writing.withPermit),
      }
    }),
  )

const rejected = (error: unknown) => {
  if (!(error instanceof HookFileProblem)) throw error
  return new Rejected({ reason: error.message })
}
