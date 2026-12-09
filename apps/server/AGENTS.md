# apps/server: layers and module conventions

The design is in [ARCHITECTURE-PLAN.md](../../ARCHITECTURE-PLAN.md), sections 2 and 2.1. This file is the short version for anyone changing the code. `test/layers.test.ts` checks the layer rules.

## Layers

A file may import its own layer and the layers below it, never one above.

| Layer | Folder | Holds |
| --- | --- | --- |
| L0 | `packages/contracts` | Schemas, RPC, events, capabilities, protocols. No logic, no I/O |
| L1 | `src/domain/` | Collaboration rules (`decide`, `evolve`). Imports only `@c3code/contracts`, `effect` and itself. No I/O, clock or randomness, and no agent names |
| L2 | `src/app/` | Team store, executor, approvals, git flow. Defines the ports (`AgentRuntime`, `GitPort`, `ProcessPort`, `AgentChannel`) |
| L3 | `src/infra/` | Git runner, processes, shell environment, secrets, security files. Knows nothing about teams or tasks |
| L4 | `src/runtime/` | Running agents: `chat/` (adapters and bridges), `providers/` (one definition per agent), launches |
| L5 | `src/transport/` | RPC, HTTP, MCP, security checks. Decodes, authenticates and hands over to L2; makes no business decisions |

- `src/main.ts` is the assembly root. It, `src/cli.ts` and `src/init.ts` may import anything; nothing imports them.
- `src/replay/` is test tooling; step A4 moves it into `test/`.
- Agent names (`"claude"`, `"codex"`, `"dsh"`, `"antigravity"`) appear only in `src/runtime/providers/` and the root files. Rules go by declared capabilities, not by name.
- `src` never imports `test/` or `sim/`.
- Existing violations are listed in `KNOWN` in `test/layers.test.ts`. Don't add to it: fix the import. When a step removes a violation, delete its line.

## Module conventions (for new code)

- One capability is one method of one service. Transport decodes, calls one method, and maps errors.
- A service module goes in this order: errors and schemas, then the `Context.Service` tag (the interface lives in it), then `make`, then `layer`. Take dependencies from the environment with `yield*`, not as parameters. Import service modules as `import * as Foo`.
- Reusable functions use `Effect.fn("Service.op")`. `runPromise` and `runPromiseExit` appear only at the edges: `main.ts`, the CLI and the bridges.
- Errors are `Schema.TaggedError` with structured fields. Don't splice `cause` into the message, and never put raw payloads, command arguments or credentials in the fields.
- Each endpoint in the transport routes says who calls it: the user (session cookie), the agent command (launch credential) or a hook (hook token). An endpoint accepts exactly one kind of caller. This is step A2.

## Checks

Run from the repo root: `pnpm check` (types, lint, format, all tests, build) and `pnpm e2e`, on Node 26 and on Node 24. GitHub CI is disabled, so these local runs are the gate.
