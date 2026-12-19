# apps/server: layers and module conventions

The design is in [ARCHITECTURE-PLAN.md](../../ARCHITECTURE-PLAN.md), sections 2 and 2.1. This file is the short version for anyone changing the code. `test/layers.test.ts` checks the layer rules.

## Layers

A file may import its own layer and the layers below it, never one above.

| Layer | Folder | Holds |
| --- | --- | --- |
| L0 | `packages/contracts` | Schemas, RPC, events, capabilities, protocols. No logic, no I/O |
| L1 | `packages/core` (`@c3code/core`) | Collaboration rules (`decide`, `evolve`). Imports only `@c3code/contracts`, `effect` and itself. No I/O, clock or randomness, and no agent names |
| L2 | `src/app/` | Team store, executor, approvals, git flow. Defines the ports in `ports.ts` (`AgentRuntimes`, `GitPort`, `ProcessPort`, `TerminalHost`), `terminalWatch.ts` (O4: what a terminal launch reports and what is typed into it) and `services.ts` (`AgentChannel`, and `Recheck`, `Changes`, `Providers`, `Terminals`, `RunningAgents`, `AgentHooks` for the transports) |
| L3 | `src/infra/` | Git runner, processes, shell environment, secrets, security files. Knows nothing about teams or tasks. Serves `GitPort` (`git/port.ts`), `ProcessPort` (`processes.ts`) and `TerminalHost` (`ptyd/host.ts`, a client of `apps/ptyd`). `hooks/` (O4) holds the hook script, each launch's hook files, and the installer. `calls/` (O5) holds each terminal launch's folder for the `c3code` command, and the command's script |
| L4 | `src/runtime/` | Running agents. `chat/` is the chat runtime (adapters, launches). `terminal/` (O3) runs a worker's own CLI in a ptyd terminal: start, paste, stop, take back after a restart. `runtimes.ts` serves `AgentRuntimes` and sends each agent to one of them. `providers/` holds each agent's definition: adapter, capabilities, checks, terminal start arguments, and what its hook calls mean (`HookDefinition`) |
| L5 | `src/transport/` | RPC, HTTP, MCP, security checks. Decodes, authenticates and hands over to L2; makes no business decisions. MCP serves `AgentChannel`. `commandCalls.ts` (O5) answers the `c3code` command's requests; MCP and it share `app/agentCalls.ts` |

- `src/main.ts` is the assembly root. It, `src/setup.ts` and `src/endTerminals.ts` may import anything; nothing in `src` imports them.
- `src/endTerminals.ts` (O7) is a small program the desktop app runs when its server is gone: it counts or ends the programs still in ptyd, with every process they started. It never changes a team; the next server finds the agents gone.
- `src/setup.ts` (`@c3code/server/setup`) is what the user's command, `apps/cli`, may use from the server: finding the CLIs, the hook installer, Git checks and the launch address. It only re-exports; importing it starts nothing. `apps/cli` imports nothing else from here, and the server never imports `apps/cli`.
- The executor (`app/executor/Supervisor.ts`) gets every port from its environment; `main.ts` provides them.
- Replays (the player and the file format) are test tooling, in `test/replays/`.
- Agent names (`"claude"`, `"codex"`, `"dsh"`, `"antigravity"`) appear only in `src/runtime/providers/` and the root files. Rules go by declared capabilities, not by name.
- `src` never imports `test/` or `sim/`.
- A capability is declared only if the provider really has it in that runtime (ARCHITECTURE-PLAN.md 2.1 rule 4). Checks of a provider's state or version are passive: they never start an MCP server, run a hook or sign in.
- `KNOWN` in `test/layers.test.ts` is empty since step A5. Don't add to it: fix the import.

## Store and executor rules (R1–R3)

- Every write from or about an agent names its launch (one launch is one process) and, for a turn, the turn. `lateReason` in core is the precondition; `TeamStore.execute` checks it inside the transaction, refuses a late write, and records it in `late_writes`. Never write agent state outside `execute`.
- Outbox statuses: `pending`, `started`, `done`, `skipped`, `failed`, `uncertain`, `retired`. Each start counts an attempt. Only `REDOABLE` steps (Git steps that read before they write) are retried, up to `MAX_ATTEMPTS`; any other step that fails or is cut short becomes `uncertain`. `failed` and `uncertain` steps are shown to the user as effects (`TeamView.effects`) until `SettleEffect`.
- After a restart, steps bound to a launch (`LAUNCH_BOUND`, and `LAUNCH_BOUND_ONCE_BEGUN` once begun) are retired, never replayed.
- A new step kind must go in exactly one of: `REDOABLE`, `LAUNCH_BOUND`, `LAUNCH_BOUND_ONCE_BEGUN`, or none (then a cut-short one waits for the user).
- Checkpoint budget: a task's record has a required part (the commit) and an optional part (the ignored files' fingerprint, `CHECKPOINT_BUDGET_MS`). Past the budget the optional part is skipped and a `CheckpointSkipped` fact is recorded; the flow goes on. A git timeout in the required part blocks with that reason and is never retried by itself. Any new costly check of a worktree gets a budget the same way.
- Every change to the database layout is a new migration in `app/store/migrations.ts`, with a test that migrates an older database. The database is copied next to itself before it is migrated.

## Hook and terminal rules (O4, O6)

- A hook call becomes a `HookFact` in the provider's definition and nothing else of it is kept: no prompt, command or output in the database, the events or the log (`o4-hooks.test.ts` searches for them). The one exception is a request the user is asked to approve (O6): its command, file names, folder and reason are saved like a chat approval's. What would be written to a file never is.
- Only a hook call or the user (`MarkIdle`) ends a terminal agent's turn or allows typing. Status reports in the output (OSC 7501) are shown, never acted on. `shownActivity` in core is the only place that picks the state to show.
- C3Code types into a terminal only where `mayType` holds, and only through `TerminalWatch.typing`, which makes the user's keys wait until it has finished. Typing is never interrupted once it has begun, and what a killed server left untyped is settled after the restart (`finishTyping`). Record the draft before the user's keys are written.
- A launch belongs to the first session that reports. A call from any other session (an agent the agent started) changes nothing.
- The hook script always exits 0 and does nothing without `C3_HOOK_CONFIG`. It prints only the answer to a question or a guarded command (`infra/hooks/replies.ts`), and only an answer the user gave may allow anything. When no answer can come, a question is left to the terminal (it prints nothing) and a guarded command is refused.
- A CLI runs the command when a hook times out. So the script must stop waiting (`ANSWER_WAIT_S`) long before the CLI stops it (`ASKING_HOOK_TIMEOUT_S`), and an installation that is not `installed` in full gets no questions (`C3_HOOK_ANSWERS`).
- A held hook call is answered from the saved approval, never from memory, so a restart loses nothing. A server request is held a few seconds at most; the script asks again.
- Guarded commands (`core/guard.ts`) are recognized by their text. That is not a security boundary: say so wherever they are described.
- What the real CLIs do with a hook's answer is in `test/fixtures/fake-terminal-cli.mjs`, seen on Claude Code 2.1.352 and codex-cli 0.174.0. Check it again with each new tested version.
- The interface (`runtime/terminal/agentHooks.ts`, O7) and `pnpm c3code hooks` use the same installer. Nothing is written that the user was not shown: `ApplyHooks` works the changes out again and refuses when they differ from the ones `PlanHooks` gave.
- The installer changes only C3Code's own entries. It refuses a file it does not understand, and never opens a CLI's login file. Tests use temporary `CLAUDE_CONFIG_DIR` and `CODEX_HOME` folders, never the user's. The hash for Codex's approval follows codex-cli 0.174.0: check it again with each new tested version.

## Module conventions (for new code)

- One capability is one method of one service. Transport decodes, calls one method, and maps errors.
- A service module goes in this order: errors and schemas, then the `Context.Service` tag (the interface lives in it), then `make`, then `layer`. Take dependencies from the environment with `yield*`, not as parameters. Import service modules as `import * as Foo`.
- Reusable functions use `Effect.fn("Service.op")`. `runPromise` and `runPromiseExit` appear only at the edges: `main.ts`, `apps/cli` and the bridges.
- Errors are `Schema.TaggedError` with structured fields. Don't splice `cause` into the message, and never put raw payloads, command arguments or credentials in the fields.
- Each route says who calls it in `ROUTE_CALLERS` (`src/transport/Security.ts`): the user (session), an agent (its launch credential), the launch credential exchange, or anyone (a fixed page with no data). The hook (`/hook`, O4) has a token per launch that opens nothing else. A route accepts exactly one kind of caller, and the server does not start if a route has none. Only user routes may have parameters.

## Checks

Run from the repo root: `pnpm check` (types, lint, format, all tests, build) and `pnpm e2e`, on Node 26 and on Node 24. GitHub CI is disabled, so these local runs are the gate.
