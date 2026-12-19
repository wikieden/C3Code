/**
 * What the user's command (apps/cli, `pnpm c3code`) needs from the server, and the only file of
 * this package it may import (`@c3code/server/setup`; test/layers.test.ts checks). It sets
 * C3Code up before a server runs: it finds the CLIs, writes the config and installs the hooks.
 * Importing it starts nothing.
 */
import { resolve } from "node:path"

/** The server's entry, for the command that starts it. */
export const SERVER_MAIN = resolve(import.meta.dirname, "main.ts")
/** The folder of the chat bridges that a config's `providers` name. */
export const BRIDGES_DIR = resolve(import.meta.dirname, "../agents")

export { checkVersion, makeGit } from "./infra/git/runner.ts"
export {
  applyInstall,
  applyUninstall,
  type FileChange,
  HookFileProblem,
  type HookPlan,
  hookSetup,
  installChanges,
  scriptPath,
  uninstallChanges,
} from "./infra/hooks/install.ts"
export { LAUNCH_CREDENTIAL_FILE } from "./infra/security/files.ts"
export { captureShellEnv, type Env } from "./infra/shellEnv.ts"
export { CLAUDE_HOOKS } from "./runtime/providers/claude.ts"
export { CODEX_HOOKS } from "./runtime/providers/codex.ts"
export { type DshLaunch, findDsh } from "./runtime/providers/dsh.ts"
export type { ProgramConfig } from "./runtime/providers/index.ts"
export { atLeast, CLI_PLACES, MIN_NODE, nodeSupported, TESTED_CLIS } from "./runtime/providers/tested.ts"
export type { HookDefinition } from "./runtime/terminal/hooks.ts"
export { LAUNCH_PATH } from "./transport/Security.ts"
