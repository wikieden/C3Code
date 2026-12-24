/** The smallest pieces every contract uses. */
import * as Schema from "effect/Schema"

/** Decoding rule 1 (c3code-approach 3.2): unknown fields are errors, nested ones included. */
export const StrictParse = { onExcessProperty: "error", errors: "all" } as const

export const Id = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,39}$/))
/** Shorter than `Id`, because agent ids add a prefix to it (`w-<taskId>`). */
export const TaskId = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,29}$/))
export const RequestId = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,64}$/))
export const Text = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4000))

/**
 * `sim-a` and `sim-b` are simulated. `claude` and `codex` run the real CLIs through a bridge.
 * dsh is reached through ACP (agents/acp-bridge.ts), as a worker only. Antigravity moved to v0.5.
 * The orchestration never branches on these names: it reads each adapter's capabilities.
 */
export const Provider = Schema.Literals(["sim-a", "sim-b", "claude", "codex", "dsh"])
export type Provider = typeof Provider.Type

/** `solo` (v0.1.2): the one agent of a direct task, which works with the user and has no C3Code tools. */
export const Role = Schema.Literals(["lead", "worker", "reviewer", "solo"])
export type Role = typeof Role.Type

export const ApprovalKind = Schema.Literals(["command", "file-change", "tool"])
export type ApprovalKind = typeof ApprovalKind.Type

/**
 * A payload with no fields. `Schema.Struct({})` alone accepts any object even with
 * `onExcessProperty: "error"` (found in M5), so the number of fields is checked too.
 */
export const NoFields = Schema.Struct({}).check(Schema.isMaxProperties(0))

/** A full git object id (SHA-1 or SHA-256). */
export const CommitId = Schema.String.check(Schema.isPattern(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/))
/** A new local branch's name. The server also checks it with `git check-ref-format --branch`. */
export const BranchName = Schema.String.check(Schema.isPattern(/^(?!-)(?!.*\.\.)[A-Za-z0-9._/-]{1,100}$/))
/** A save's commit message: some words, and no control characters but line ends and tabs. */
export const CommitMessage = Schema.String.check(
  Schema.isMaxLength(4000),
  // oxlint-disable-next-line no-control-regex
  Schema.isPattern(/^(?=[\s\S]*\S)[^\u0000-\u0008\u000b-\u001f\u007f]*$/),
)
/** A path inside the repository, as git lists it. */
export const RepoPath = Schema.String.check(Schema.isMaxLength(1000))
