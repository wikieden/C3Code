/**
 * O7: installing and removing C3Code's hook from the interface. The user first sees exactly
 * which files change (`HookChanges`); applying it sends back `seen`, so what is written is what
 * was shown.
 */
import * as Schema from "effect/Schema"
import { HookSetup } from "./activity.ts"
import { Provider } from "./primitives.ts"

export const HookAction = Schema.Literals(["install", "uninstall"])
export type HookAction = typeof HookAction.Type

/** One CLI that can run in a terminal here, and whether C3Code's hook is in its settings. */
export const HookInfo = Schema.Struct({
  provider: Provider,
  setup: HookSetup,
  /** The settings file that holds its hooks. */
  file: Schema.String,
})
export type HookInfo = typeof HookInfo.Type

export const HookFileChange = Schema.Struct({
  path: Schema.String,
  change: Schema.Literals(["created", "changed", "removed"]),
  /** Where the file is copied before its first change, or null when no copy is made. */
  copy: Schema.NullOr(Schema.String),
})
export type HookFileChange = typeof HookFileChange.Type

export const HookChanges = Schema.Struct({
  provider: Provider,
  action: HookAction,
  /** Every file that is written or removed; empty when there is nothing to do. */
  files: Schema.Array(HookFileChange),
  /** When the CLI then runs the hook. */
  events: Schema.Array(Schema.String),
  /** Names this exact set of changes. */
  seen: Schema.String,
})
export type HookChanges = typeof HookChanges.Type

export const HookApplied = Schema.Struct({
  info: HookInfo,
  /** Copies that stay, because the user's settings changed since they were made. */
  kept: Schema.Array(Schema.String),
})
export type HookApplied = typeof HookApplied.Type
