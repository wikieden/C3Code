# apps/web: the terminal view

This file covers the terminal view only (Orca route O2). The interface's design is in [ui-design.md](../../ui-design.md).

The "Terminal" tab of an agent's panel shows the terminal that agent runs in. It finds the terminal by team and agent, and never starts one. The conversation stays the default view.

| File | Holds |
| --- | --- |
| `src/components/TerminalTab.tsx` | The tab: its words, and when xterm.js is loaded (only when there is a terminal to show) |
| `src/terminal/feed.ts` | Watching, continuing after a lost connection, sizes. No browser code |
| `src/terminal/input.ts` | Typed and pasted text on its way to the server |
| `src/terminal/xtermScreen.ts` | xterm.js itself |
| `build/xtermCsp.ts`, `src/terminal/xtermStyles.ts` | Keep xterm.js inside the page's Content-Security-Policy |

## Rules for changing it

- **The page's policy stays `style-src 'self'`.** xterm.js 6 writes three `<style>` elements and one `style` attribute, which the browser blocks. The build replaces exactly those four calls. It stops if a new xterm.js has more, fewer or different ones: review the new calls, then change the pattern. Never loosen the policy instead.
- **Output is not trusted.** It draws, and nothing else: links do nothing, the title is ignored, and no clipboard add-on is used. Add no xterm.js add-on without checking what output can make it do.
- **Typing is never sent twice.** One request at a time. A failed one is dropped, and the user is told: part of it may have arrived, and a second Enter could run a command again.
- **Old questions get no answer.** Programs ask the terminal things ("where is the cursor?") and xterm.js answers as if it were typing. Output from before the watch (`liveFrom`) is shown with input off, so the program does not receive those answers late.
- **Live output that comes late stays live.** The user must always be able to press Ctrl+C during a flood.
- **Pasted text loses its control characters**, so it cannot end a bracketed paste and run the rest.
- **Keys.** Esc, Tab and Shift+Tab go to the program. Shift+Esc leaves the terminal, and the hint under it says so. xterm.js sends Shift+Tab but also lets the browser move focus, so `xtermScreen.ts` stops that. Cmd shortcuts stay the system's.

## Tests

- `test/terminal.test.ts`: typing, paste, following, the build step.
- `e2e/terminal.spec.ts`: the tab on a simulated terminal (`fixtures/terminal.ts`, scene `terminal`).
- `e2e-server/terminal.spec.ts`: the built page, a real server and a real ptyd: colours under the policy, `vi`, `less`, Korean and Japanese input, a flood, a server restart.
- `apps/desktop/test/app.e2e.ts`: Cmd+Q with the cursor in the terminal.
