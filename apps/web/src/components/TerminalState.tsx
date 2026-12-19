/**
 * O4: what the program in an agent's terminal is doing and who said so, why messages for it
 * wait, and what is missing when C3Code's hook does not report (ORCA-ROUTE-PLAN section 9).
 */
import type { Agent, Team, UserCommand } from "@c3code/contracts"
import { useState } from "react"
import { useApp } from "../app/App.tsx"
import { canMarkIdle, holding, queuedFor, terminalState, type TerminalState as State } from "../model/activity.ts"
import { T } from "../text/zh.ts"

/** The state with its source, for example "空闲 · 来自它的 hook · 14:02". */
export const activityText = (state: State): string =>
  [
    state.card?.ask === undefined
      ? T.activity.state(state, state.tool)
      : T.activity.card(state.card.ask, state.card.request.tool),
    ...(state.card !== null || state.source === "none" || (state.state === "unknown" && state.source === "user")
      ? []
      : [T.activity.source[state.source]]),
    ...(state.at === null ? [] : [T.time(state.at)]),
  ].join(" · ")

export function TerminalState({ team, agent }: { readonly team: Team; readonly agent: Agent }) {
  const { act, now, state: app, openHooks } = useApp()
  const [busy, setBusy] = useState(false)
  const state = terminalState(agent, now, team.approvals)
  if (state === null) return null
  const { launchId } = agent
  const queued = queuedFor(team, agent)
  const why = holding(agent, state)
  const held = why !== null && (queued > 0 || why === "draft" || why === "paused")
  const offer = held && launchId !== null && team.status === "active" && canMarkIdle(agent, state, now)
  const missing = agent.hooks === null || agent.hooks === "installed" ? null : T.activity.setup[agent.hooks]
  /** O7: as it is now. The agent's own state is from when it was started. */
  const setup = missing === null ? undefined : app.hooks.find((h) => h.provider === agent.provider)?.setup
  const run = async (command: UserCommand) => {
    if (busy) return
    setBusy(true)
    await act(command)
    setBusy(false)
  }
  return (
    <div className="stack" data-activity={state.state} data-from={state.source}>
      <p className="small">{activityText(state)}</p>
      {missing !== null && (
        <p className="note" data-hooks={agent.hooks}>
          {missing}
          {setup === "installed" ? T.activity.installedSince : T.activity.missing}
        </p>
      )}
      {(setup === "not-installed" || setup === "changed") && (
        <button className="btn sm self-start" onClick={() => openHooks(agent.provider, "install")}>
          {T.activity.install}
        </button>
      )}
      {held && (
        <p className="small" data-holding={why}>
          {queued > 0 && T.activity.queued(queued)}
          {T.activity.holding[why]}
        </p>
      )}
      {offer && (
        <button
          className="btn sm self-start"
          disabled={busy}
          onClick={() => void run({ _tag: "MarkIdle", agentId: agent.id, launchId })}
        >
          {T.activity.markIdle}
        </button>
      )}
      {why === "paused" && team.status === "active" && (
        <button
          className="btn sm self-start"
          disabled={busy}
          onClick={() => void run({ _tag: "ContinueAgent", agentId: agent.id })}
        >
          {T.tray.continueAgent}
        </button>
      )}
    </div>
  )
}
