/**
 * The ports the application (L2) uses to act on the world (ARCHITECTURE-PLAN.md section 2):
 * processes, git, and running agents. The application defines them; infra (L3) and the
 * agent runtime (L4) implement them, and main.ts connects the two. The application never
 * imports an implementation.
 */
import * as Context from "effect/Context"
import type * as Effect from "effect/Effect"
import type * as Scope from "effect/Scope"
import type {
  ApprovalRequest,
  ChangesView,
  FaultReason,
  GitWarning,
  MergeEntry,
  PtySignal,
  Team,
  TerminalInfo,
  TurnOutcome,
} from "@c3code/contracts"
import type { Agent } from "@c3code/core"
import type { RuntimeHost } from "./executor/executor.ts"
import type { TeamStore } from "./store/TeamStore.ts"

// ---------------------------------------------------------------- processes

/** One launch's process group, as recorded. */
export interface Launch {
  readonly launchId: string
  /** Null when the server ended before it could record the process. */
  readonly pid: number | null
  readonly startTime: string | null
}

/** Whether any process of a launch is left. "unknown" when it could not be told. */
export type Check = "exited" | "alive" | "unknown"

export class ProcessPort extends Context.Service<
  ProcessPort,
  {
    readonly check: (launch: Launch) => Promise<Check>
    /** Records the launch's current processes, so they can still be found if they leave the group. */
    readonly observe: (launch: Launch) => Promise<void>
    /** Signals the launch's processes and waits for them to end. */
    readonly stop: (launch: Launch) => Promise<Check>
  }
>()("c3code/ProcessPort") {}

// ---------------------------------------------------------------- git

export interface GitCall {
  readonly cwd: string
  readonly args: ReadonlyArray<string>
  /** Extra variables: only `GIT_INDEX_FILE` and the author and committer ones. */
  readonly env?: Readonly<Record<string, string>> | undefined
  /** Reads of the user's checkout pass true, so `status` does not refresh their index. */
  readonly readOnly?: boolean | undefined
  readonly input?: string | Uint8Array | undefined
  /** Milliseconds before this call is killed; the runner's limit when absent. */
  readonly timeout?: number | undefined
}

export interface GitResult {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
  /** True when git was killed for taking longer than its time limit. */
  readonly timedOut?: boolean | undefined
}

/**
 * The ignored files' fingerprint, part of a checkpoint (a task's record). `skipped`: why it
 * covers only some of them, or none: there were more than C3Code compares ("too-many"), or
 * reading them took longer than the checkpoint's time budget ("over-budget"). Ignored files
 * not covered are not compared later.
 */
export interface IgnoredFingerprint {
  readonly hash: string
  readonly complete: boolean
  readonly skipped: "too-many" | "over-budget" | null
}

export interface Recorded {
  readonly commit: string
  readonly tree: string
}

export interface RecordOptions {
  readonly parents: ReadonlyArray<string>
  readonly message: string
  readonly exclude: ReadonlyArray<string>
  readonly author: Readonly<Record<string, string>>
  readonly date?: string | undefined
  readonly scratch: string
}

export interface Inspection {
  readonly head: string | null
  readonly refused: string | null
  readonly warnings: ReadonlyArray<GitWarning>
  readonly configHash: string | null
}

export type MergeOutcome =
  | {
      readonly _tag: "Merged"
      readonly entries: ReadonlyArray<MergeEntry>
      readonly commit: string
      readonly newFiles: ReadonlyArray<string>
      readonly newFilesComplete: boolean
    }
  | {
      readonly _tag: "Conflict"
      /** Tasks merged before the conflict. */
      readonly entries: ReadonlyArray<MergeEntry>
      /** The merge result the conflicting task was merged into. */
      readonly at: string
      readonly taskId: string
      readonly files: ReadonlyArray<string>
      /** The tree git wrote, with conflict markers in the conflicting files. */
      readonly tree: string
    }
  | { readonly _tag: "Failed"; readonly reason: string }

/**
 * Every git operation the Git flow uses. Each one goes through C3Code's git runner (M6 plan
 * 2.3); the implementation is infra/git/port.ts.
 */
export class GitPort extends Context.Service<
  GitPort,
  {
    readonly run: (call: GitCall) => Promise<GitResult>
    /** Runs one call and returns its stdout, or null if git failed. */
    readonly out: (
      cwd: string,
      args: ReadonlyArray<string>,
      extra?: Omit<GitCall, "cwd" | "args">,
    ) => Promise<string | null>
    readonly identity: (repo: string) => Promise<Record<string, string>>
    /** "timeout": a git call took longer than the runner's limit; nothing is retried by itself. */
    readonly recordWorktree: (worktree: string, options: RecordOptions) => Promise<Recorded | "timeout" | null>
    readonly worktreeTree: (worktree: string, exclude: ReadonlyArray<string>, scratch: string) => Promise<string | null>
    /** Reads the ignored files within `budgetMs`, or reports that it skipped them. */
    readonly ignoredFingerprint: (worktree: string, budgetMs: number) => Promise<IgnoredFingerprint | null>
    readonly changedBetween: (cwd: string, from: string, to: string) => Promise<ReadonlyArray<string> | null>
    /** Files that still hold a conflict marker line in this worktree. */
    readonly conflictMarkers: (worktree: string, files: ReadonlyArray<string>) => ReadonlyArray<string>
    /** Files `to` has and `from` has not, up to a limit; `complete` is false past it. */
    readonly newFiles: (
      repo: string,
      from: string,
      to: string,
    ) => Promise<{ readonly files: ReadonlyArray<string>; readonly complete: boolean } | null>
    /** A commit's date in the form GIT_*_DATE takes. */
    readonly commitDate: (repo: string, commit: string) => Promise<string | null>
    readonly mergeAll: (
      repo: string,
      base: string,
      tasks: ReadonlyArray<{ readonly taskId: string; readonly commit: string }>,
      author: Readonly<Record<string, string>>,
    ) => Promise<MergeOutcome>
    readonly mergeTree: (
      cwd: string,
      ours: string,
      theirs: string,
    ) => Promise<{ readonly tree: string; readonly conflict: boolean; readonly files: ReadonlyArray<string> } | null>
    readonly mergeCommit: (
      cwd: string,
      tree: string,
      parents: readonly [string, string],
      message: string,
      author: Readonly<Record<string, string>>,
    ) => Promise<string | null>
    readonly moveRef: (repo: string, ref: string, to: string, from: string | null) => Promise<boolean>
    /** The repository's shared `.git` folder. */
    readonly commonDir: (repo: string) => Promise<string | null>
    readonly configHash: (common: string) => string
    readonly inspectRepo: (
      repo: string,
      tasks: ReadonlyArray<{ readonly taskId: string; readonly scope: ReadonlyArray<string> }>,
      /** The commit to start from; absent: the checkout's HEAD. */
      from?: string,
    ) => Promise<Inspection>
    readonly changesView: (repo: string, team: Team) => Promise<ChangesView | string>
    /** M3: files changed in a worktree since `base`, for teams without the Git layer. */
    readonly changedFiles: (worktree: string, base: string) => Promise<ReadonlyArray<string> | null>
  }
>()("c3code/GitPort") {}

// ---------------------------------------------------------------- running agents

/** What an agent's runtime tells the executor, decoded from what the agent sent. */
export type AgentSignal =
  | { readonly type: "ready"; readonly sessionId: string; readonly tools: ReadonlyArray<string> }
  | { readonly type: "started"; readonly turnId: string; readonly providerTurnId: string }
  | {
      readonly type: "ended"
      readonly turnId: string
      readonly providerTurnId: string | null
      readonly outcome: TurnOutcome
    }
  /** The agent wants approval for something. C3Code sends `reply`, which always denies it. */
  | { readonly type: "approval"; readonly reply: string }
  | { readonly type: "fault"; readonly reason: FaultReason }
  /** The agent finished saying something to the user. Never blank. */
  | { readonly type: "said"; readonly text: string }
  /** The agent asks to do something (M3). It waits until C3Code sends `answer` or `cancel`. */
  | { readonly type: "ask"; readonly key: string; readonly request: ApprovalRequest }
  /** An approved action finished. */
  | { readonly type: "done"; readonly key: string }
  /** The agent read something without asking, which its CLI allows. Recorded, not stopped. */
  | { readonly type: "unapproved"; readonly tool: string; readonly detail: string | null }

/** One way of running agents (step A5), built for the executor that uses it. */
export interface AgentRuntime {
  /** Starts the agent's launch. Its lines, its exit and a ready timeout come back through the host. */
  readonly start: (teamId: string, agent: Agent) => Effect.Effect<void>
  /** Sends the agent its next turn. False if it is not running here or the rules refused. */
  readonly send: (teamId: string, agent: Agent, launchId: string) => Effect.Effect<boolean>
  /** Ends the launch: withdraws what nobody answered, closes it, records how it ended. */
  readonly stop: (teamId: string, agent: Agent, launch: Launch) => Effect.Effect<boolean>
  /** The secrets of a running launch, to keep out of what is saved. Null if it is not running here. */
  readonly secretsOf: (launchId: string) => ReadonlyArray<string> | null
  /** Whether the launch is being stopped now, so its exit is recorded by `stop`. */
  readonly stopping: (launchId: string) => boolean
  /** The decoder of a running launch's lines. Null if it is not running here any more. */
  readonly decoderOf: (launchId: string) => ((line: string) => ReadonlyArray<AgentSignal>) | null
  /** Saves, then writes, a line to a running launch. Does nothing if it is not running. */
  readonly write: (launchId: string, text: string) => Effect.Effect<void>
  /** Saves, then writes, the answer to an `ask`. Does nothing if the launch is not running. */
  readonly answer: (launchId: string, key: string, approve: boolean, note: string | null) => Effect.Effect<void>
  /**
   * O3, after a restart: takes back the saved launches whose program still runs (terminal
   * launches, held by ptyd) and returns their launch ids. A chat launch never outlives the
   * server, so the chat runtime returns none.
   */
  readonly adopt: (
    saved: ReadonlyArray<{ readonly teamId: string; readonly agent: Agent }>,
  ) => Effect.Effect<ReadonlyArray<string>>
  /** O4, after a restart: every saved team was looked at, so what ended launches left can go. */
  readonly recovered: Effect.Effect<void>
}

/**
 * The ways this server runs agents: the chat runtime, a bridge process per launch
 * (runtime/chat/runtime.ts), and since O3 the terminal runtime, the agent's own CLI in a
 * terminal ptyd holds (runtime/terminal/runtime.ts). runtime/runtimes.ts picks one per launch.
 */
export class AgentRuntimes extends Context.Service<
  AgentRuntimes,
  { readonly make: (host: RuntimeHost) => Effect.Effect<AgentRuntime, never, TeamStore | Scope.Scope> }
>()("c3code/AgentRuntimes") {}

// ---------------------------------------------------------------- terminals (O1)

/**
 * One connection to ptyd, the process that holds every terminal (apps/ptyd). Terminals
 * outlive the connection and the server: after a restart the server connects again, lists
 * them, and attaches from the offset it last saw. Implemented by infra/ptyd/host.ts.
 */
export interface TerminalConnection {
  /** Changes when ptyd itself restarted: its terminals are then gone. */
  readonly daemonId: string
  readonly open: (request: {
    readonly terminalId: string
    readonly file: string
    readonly args: ReadonlyArray<string>
    readonly cwd: string
    readonly env: Readonly<Record<string, string>>
    readonly cols: number
    readonly rows: number
  }) => Promise<TerminalInfo>
  readonly attach: (
    terminalId: string,
    from?: number | null,
  ) => Promise<{
    readonly terminal: TerminalInfo
    readonly start: number
    readonly data: string
    readonly truncated: boolean
  }>
  readonly detach: (terminalId: string) => Promise<void>
  readonly write: (terminalId: string, data: string) => Promise<void>
  readonly resize: (terminalId: string, cols: number, rows: number) => Promise<void>
  readonly signal: (terminalId: string, signal: PtySignal) => Promise<void>
  readonly forget: (terminalId: string) => Promise<void>
  readonly list: () => Promise<ReadonlyArray<TerminalInfo>>
  readonly onOutput: (f: (terminalId: string, offset: number, data: string) => void) => () => void
  readonly onExit: (f: (terminalId: string, exitCode: number | null, signal: number | null) => void) => () => void
  readonly onClose: (f: () => void) => () => void
  readonly close: () => void
}

export class TerminalHost extends Context.Service<
  TerminalHost,
  {
    /** Connects to ptyd, starting it if none runs. Fails if it speaks no protocol version in common. */
    readonly connect: () => Promise<TerminalConnection>
    /** Connects to the ptyd that runs, or returns null. Looking at a terminal never starts ptyd. */
    readonly find: () => Promise<TerminalConnection | null>
  }
>()("c3code/TerminalHost") {}
