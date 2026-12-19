# apps/ptyd: the terminal daemon

ptyd holds every agent's terminal, so terminals outlive the server and the desktop app (Orca route O1; ARCHITECTURE-PLAN 2.1 item 5). It knows terminals only, never teams, tasks or agents. Its clients use `src/client.ts`; the server reaches it through the `TerminalHost` port (`apps/server/src/infra/ptyd/host.ts`).

## Rules for changing it

- **Protocol.** The messages are in `packages/contracts/src/ptyd.ts`. Any change to them needs a new `PTYD_PROTOCOL_VERSION`, and a released version never changes: `packages/contracts/test/ptyd-protocol.test.ts` holds a fingerprint of each version and fails otherwise. A client and ptyd with no version in common get `Refused`. Clients never stop or replace such a ptyd, because it may hold terminals still at work.
- **Socket ownership** (`src/endpoint.ts`, after Orca's rules):
  - Only a ptyd publishing itself changes the path, and only to replace an owner it has just proven dead.
  - Only "refused" or "missing" proves an owner dead. A timeout or a permission error proves nothing.
  - Nothing that is not a socket is touched.
  - There is no cleanup sweeper, and the path is never deleted on stop.
  - `test/endpoint.test.ts` covers each rule.
- **Resource budget** (COMBINED-DESIGN 1.3), each with a test:
  - each terminal keeps at most `--buffer-chars` of output (1 MiB by default);
  - at most `--max-terminals` run at once (32 by default);
  - at most 16 exited terminals are kept;
  - a client with more than 16 MiB of unread output is disconnected and must attach again;
  - a program that cannot start is reported once and never started again by ptyd.
- **Memory.** ptyd runs with `--max-semi-space-size=1` (`PTYD_NODE_FLAGS` in `src/client.ts`). Without it, V8 keeps enlarging its young generation under steady output: resident memory grew 45% in 2 minutes while the heap after collection stayed flat. `test/soak.test.ts` runs 10 busy agents for 20 seconds in every check; at most 10% over the baseline. For the plan's full hour, run:
  ```bash
  C3_SOAK_MS=3600000 pnpm --filter @c3code/ptyd exec vitest run test/soak.test.ts
  ```
  How it measures, and why (2026-12-18, measured on Node 24.22.3 and 26.13.1):
  - Both readings come right after a forced collection (`test/fixtures/memory-probe.mjs`). ptyd's live memory is flat, but V8 lets garbage gather between full collections: usually 8 MB, and 20 MB when it skips the early one. The earlier test read `ps` after 5 and 20 seconds, so a skipped collection looked like 10% growth.
  - It reads macOS's `footprint`, not `ps`. On a busy machine macOS pages out unchanged memory: `ps` fell from 132 MB to 82 MB while ptyd held the same.
  - A forced collection hides a growing young generation, so its size is checked by itself (2 MB with `PTYD_NODE_FLAGS`, 26 to 64 MB without).
  - Change the test only with a leak planted in `src/daemon.ts` to prove that it still fails.
- **node-pty 1.1.0** (installed with the user's OK, 2026-12-09):
  - Its install scripts never run (`pnpm-workspace.yaml`). It loads the prebuilt binary from its own `prebuilds/` folder.
  - Its macOS `spawn-helper` is shipped without the execute bit. ptyd sets that bit at startup (`src/spawnHelper.ts`); otherwise every terminal fails with "posix_spawnp failed".
  - On macOS a missing program or folder shows up only as a silent exit with code 1, so ptyd checks both first and answers `Failed` with the reason.
- **Who stops ptyd.** Only the desktop app, when the user quits it and no agent is to go on (O7, `apps/server/src/endTerminals.ts`). The server never does.
- **Signals** go to the terminal's whole process group, so the program's children get them too.
- **ptyd answers for the terminal** (O3, `src/screen.ts`). Every terminal is also run through `@xterm/headless` 6.0.0 (MIT, installed with the user's OK). It answers the program's questions (cursor position, device attributes, mode reports) while the program runs, whether or not a client is attached. It also answers the question whether status reports are read (OSC 7501 `?`, O4); without that answer Claude Code sends none. It keeps the modes the program set (`TRACKED_PRIVATE_MODES`, keypad) for `TerminalInfo.modes`. Clients never answer. It has no scrollback: it is for answers and modes, not for drawing. Colour (OSC 10/11), XTVERSION and kitty keyboard questions go unanswered.
- **Protocol version 2** added `modes`. Version 1 clients still connect, and get messages exactly as version 1 had them (`toVersion1` in `src/daemon.ts`); `test/daemon.test.ts` decodes them strictly with the version 1 schema.
