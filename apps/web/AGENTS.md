# apps/web: the terminal view

This file covers the terminal view only (Orca route O2). The interface's design is in [ui-design.md](../../ui-design.md).

The "Terminal" tab of an agent's panel shows the terminal that agent runs in. It finds the terminal by team and agent, and never starts one. The conversation stays the default view. Since O3 a worker may run in a terminal (`agent.runtime`); the tab words "no terminal" by that.

| File | Holds |
| --- | --- |
| `src/components/TerminalTab.tsx` | The tab: its words, and when xterm.js is loaded (only when there is a terminal to show) |
| `src/components/TerminalState.tsx`, `src/model/activity.ts` | O4: what the agent is doing and who reported it, why messages wait, and what the user can do about it |
| `src/terminal/feed.ts` | Watching, continuing after a lost connection, sizes. No browser code |
| `src/terminal/input.ts` | Typed and pasted text on its way to the server |
| `src/terminal/xtermScreen.ts` | xterm.js itself |
| `build/xtermCsp.ts`, `src/terminal/xtermStyles.ts` | Keep xterm.js inside the page's Content-Security-Policy |

## Rules for changing it

- **The page's policy stays `style-src 'self'`.** xterm.js 6 writes three `<style>` elements and one `style` attribute, which the browser blocks. The build replaces exactly those four calls. It stops if a new xterm.js has more, fewer or different ones: review the new calls, then change the pattern. Never loosen the policy instead.
- **Output is not trusted.** It draws, and nothing else: links do nothing, the title is ignored, and no clipboard add-on is used. Add no xterm.js add-on without checking what output can make it do.
- **Typing is never sent twice.** One request at a time. A failed one is dropped, and the user is told: part of it may have arrived, and a second Enter could run a command again.
- **The page never answers a program's questions** ("where is the cursor?", "what terminal are you?"). ptyd answers them, once, even with no page open (O3); if two pages answered too, the program would get three answers. `silence()` in `xtermScreen.ts` stops xterm.js from answering. Add a handler there for any new kind of question xterm.js learns to answer.
- **Modes come back with dropped output.** When the start of the output was dropped, the screen first sets the modes ptyd kept (bracketed paste, alternate screen, mouse, keypad; `src/terminal/modes.ts`), so a long-running program still gets pastes the way it asked.
- **Live output that comes late stays live.** The user must always be able to press Ctrl+C during a flood.
- **Pasted text loses its control characters**, so it cannot end a bracketed paste and run the rest.
- **Keys.** Esc, Tab and Shift+Tab go to the program. Shift+Esc leaves the terminal, and the hint under it says so. xterm.js sends Shift+Tab but also lets the browser move focus, so `xtermScreen.ts` stops that. Cmd shortcuts stay the system's.

- **A state always names its source** (O4): the agent's hook, the terminal's report, or the user. A question in the terminal counts as "needs you" only after `ASK_SETTLES_MS`, because a CLI that approves an action by itself also reports a question for a moment. `useNow` draws the page again at that time.

## The hook's dialog (O7)

`src/components/HookDialog.tsx` installs and removes C3Code's hook. It shows every file first and changes nothing until the user confirms; after a refusal the user looks again. Tests: `e2e/hooks.spec.ts` (simulated settings, `fixtures/hooks.ts`) and one test in `e2e-server/terminal.spec.ts` with a real server and a temporary settings folder.

## Tests

- `test/terminal.test.ts`: typing, paste, following, the build step.
- `test/activity.test.ts`, `e2e/activity.spec.ts`: the state, its source, questions, and messages held back (scenes `terminal`, `terminal-no-hooks`).
- `e2e/terminal.spec.ts`: the tab on a simulated terminal (`fixtures/terminal.ts`, scene `terminal`).
- `e2e-server/terminal.spec.ts`: the built page, a real server and a real ptyd: colours under the policy, `vi`, `less`, Korean and Japanese input, a flood, a server restart.
- `apps/desktop/test/app.e2e.ts`: Cmd+Q with the cursor in the terminal.
