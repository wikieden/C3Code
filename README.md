# C3Code

**A local control plane for teams of coding agents.**

C3Code lets several coding agents work on one goal in your repository, with you in charge. One agent leads and plans. Others do the work in their own git worktrees. A fresh session reviews the merged result. Every plan, permission, conflict and save goes through you.

C3Code does not write code itself, and it is not another agent. It drives the agent CLIs you already have installed (Claude Code, Codex, and others) and keeps them in check.

> **Status: pre-release.** v0.1 is not released yet. It runs from source, on macOS only. See [Status](#status) and [Limitations](docs/limitations.md) before you try it.

## Why

Running agents in parallel is easy. Knowing what they actually did is hard. C3Code focuses on the second part:

- **You approve the plan** before any agent starts working.
- **Each worker gets its own git worktree** on a new branch. Your current branch and uncommitted changes are never touched.
- **Permission requests come to you.** The lead agent cannot approve actions for you.
- **Scope checks.** Changes outside a task's agreed scope are listed and need your OK.
- **C3Code merges, not the agents.** Conflicts stop the merge and keep both sides; nothing is resolved without you.
- **Review in a fresh session**, preferably by an agent from a different vendor. Up to two rounds of rework, then you decide.
- **Results are saved to a new local branch.** Nothing is pushed. Results are always marked "unverified": a review is another agent's opinion, not proof.
- **Honest about process state.** C3Code checks for leftover agent processes before it continues, merges or saves, and stops if it cannot tell.

## How it works

```
Your goal → lead agent proposes a plan → [you approve] → workers run in parallel
          → C3Code merges → fresh-session review → [you check] → save to a new branch
```

| Role | Does | Cannot |
| --- | --- | --- |
| **You** | Approve plans, permissions, conflicts and saves | — |
| **Lead agent** | Plans the work, answers in-scope questions, coordinates rework | Approve actions, add agents or widen scope on its own, edit code |
| **Worker agent** | Completes one task in its own worktree | Start other agents, or message them around C3Code |
| **Reviewer agent** | Checks the merged result in a new session | Change files, or call the result "verified" |
| **C3Code** | Runs worktrees, state, messages and merges; enforces the limits | Resolve conflicts on its own, or change your current branch |

Claude Code and Codex can take any role. dsh (DeepSeek Harness) can work as a worker through ACP.

v0.1 limits: up to 3 agents besides the lead, one level of delegation, 2 rounds of rework, and 30 minutes of continuous work per agent (time spent waiting for you does not count).

## Architecture

```
Desktop app (Electron) ──starts──▶ C3Code server (Node, 127.0.0.1 only) ◀──WebSocket── Web UI (React)
                                        │
                                        ▼
                         one bridge process per agent
               Claude (Agent SDK) · Codex (app-server) · dsh (ACP)
                                        │
                                        ▼
                    your own claude / codex / dsh installation
```

The core is event-sourced: commands become events and outbox intents in one transaction, so C3Code can recover after a crash or restart. The collaboration rules are pure functions that only look at each agent's declared capabilities, never at its name.

| Path | Contents |
| --- | --- |
| `packages/contracts` | Schemas for commands, events, views, RPC and MCP tools |
| `packages/core` | Collaboration rules (`decide` and `evolve`), pure and agent-agnostic |
| `apps/server` | Storage, outbox, supervisor, Git flow, agent adapters and bridges, transport |
| `apps/cli` | The user's command, `pnpm c3code` (`init`, `hooks`, `open`) |
| `apps/web` | The web UI |
| `apps/desktop` | The Electron shell |
| `apps/ptyd` | The terminal daemon: holds every agent terminal, so terminals outlive the server and the app |

More detail: [ARCHITECTURE-PLAN.md](ARCHITECTURE-PLAN.md) (in Chinese).

## Status

| Stage | What | State |
| --- | --- | --- |
| M0–M1 | Spike; Claude Code and Codex collaborate through C3Code (both lead in turn) | Done |
| M2–M8 | Tools and approvals, ACP (dsh), server core, Git layer, web UI, real end-to-end runs, install docs | Done |
| A1–A5, R1–R3 | Layered architecture; hardening (conditional writes, outbox retries, recovery after restart) | Done |
| O1–O8 | Terminal route: agents run in their own terminal UI with your own sign-in, plus hooks, a `c3code` command for agents, and the desktop app | In progress (O1–O7 done, though no real agent has used the `c3code` command or been asked through an approval card in a terminal yet; chat is the default, and each agent can be chosen to run in a terminal) |

v0.1 ships after O1–O8 are done and we hear back from Anthropic about running Claude Code this way. Plans for later versions (remote access, trusted merge, more ACP agents, budgets) are in [release-plan.md](release-plan.md) (in Chinese).

## Try it from source

Requirements: macOS, Node 24.22.3 or later (development uses 26.13.1), Git 2.38 or later, and at least one of Claude Code or Codex, signed in.

```bash
git clone https://github.com/wikieden/C3Code.git c3code
```

```bash
cd c3code && corepack pnpm install --frozen-lockfile && corepack pnpm build
```

```bash
corepack pnpm c3code init --repo <your project> --claude-model <Claude model id> --codex-model <Codex model id>
```

`init` finds your CLIs, writes `~/.c3code/config.json`, and prints the two commands that start the server and open the UI.

By default Claude Code uses your own Anthropic API key (`ANTHROPIC_API_KEY`). Codex uses your own sign-in in `~/.codex`. Each agent is billed to your own account under its vendor's terms. Full steps, including the optional macOS app: [docs/install.md](docs/install.md) (in Chinese).

## Limitations

Please read [docs/limitations.md](docs/limitations.md) (in Chinese) first. The main points:

- **A worktree is not a sandbox.** Agents can read and write outside it. Codex can read files anywhere on your computer.
- **Agents see your shell environment,** including keys for other services, unless you turn variables off per agent.
- **Your code and messages go to each agent's vendor** (Anthropic, OpenAI, DeepSeek).
- **No cost limits** in v0.1, and no token or cost display.
- **macOS only.** The desktop app is not signed or notarized.

## Development

```bash
corepack pnpm check
```

`check` runs the version check, type checks, lint, format check, tests and build. The browser and desktop end-to-end tests run with `corepack pnpm e2e`.

Most design documents and reports in this repository are written in Chinese.

## License

[Apache License 2.0](LICENSE).

Claude and Claude Code are trademarks of Anthropic. Codex is a trademark of OpenAI. DeepSeek is a trademark of DeepSeek. C3Code is an independent project and is not affiliated with or endorsed by any of them.
