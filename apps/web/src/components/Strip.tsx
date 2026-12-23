/**
 * The team strip above the message box (ui-design 2): each agent's state in words and an
 * icon, and its last real progress line. Open by default only on a wide, tall window while
 * someone works or something waits; the user's choice wins after that.
 */
import { useEffect, useState, useSyncExternalStore } from "react"
import { useAnnounce } from "../a11y/live.tsx"
import { useApp } from "../app/App.tsx"
import { agentName, isDirect, stripRows } from "../model/team.ts"
import { STATUS, STATUS_ICON, T, wordsOf } from "../text/zh.ts"
import { ConfirmStop } from "./Dialog.tsx"
import { activityText } from "./TerminalState.tsx"

const roomy = "(min-width: 821px) and (min-height: 700px)"
const useRoomy = () =>
  useSyncExternalStore(
    (onChange) => {
      const query = matchMedia(roomy)
      query.addEventListener("change", onChange)
      return () => query.removeEventListener("change", onChange)
    },
    () => matchMedia(roomy).matches,
  )

export function Strip({ pendingCount }: { readonly pendingCount: number }) {
  const { team, openPanel, act, now } = useApp()
  const announce = useAnnounce()
  const wide = useRoomy()
  const [choice, setChoice] = useState<boolean | null>(null)
  const [confirming, setConfirming] = useState(false)
  const rows = team === null ? [] : stripRows(team.team, team.entries, now)
  const statuses = rows.map((r) => `${r.agent.id}:${r.status}`).join(",")
  const [last, setLast] = useState(statuses)

  // A changed state is announced, politely; focus stays where it is.
  useEffect(() => {
    if (statuses === last || team === null) return
    const before = new Map(last.split(",").map((s) => s.split(":") as [string, string]))
    for (const row of rows) {
      if (before.get(row.agent.id) !== row.status)
        announce(T.live.status(agentName(team.team, row.agent), STATUS[row.status]), { key: `status:${row.agent.id}` })
    }
    setLast(statuses)
  }, [statuses, last, rows, team, announce])

  if (team === null || rows.length === 0) return null
  const words = wordsOf(team.team)
  const running = team.team.status === "active" && rows.some((r) => r.status === "working" || r.status === "queued")
  const open = choice ?? (wide && (running || pendingCount > 0))
  const waiting = rows.filter((r) => r.status === "needs-you").length
  const list = (
    <ul className="plain">
      {rows.map((row) => (
        <li key={row.agent.id}>
          <button
            className="worker"
            onClick={(e) => openPanel({ kind: "agent", agentId: row.agent.id }, e.currentTarget)}
          >
            <span className="grow">
              <span className="clip block">{agentName(team.team, row.agent)}</span>
              {row.terminal !== null && <span className="small clip block">{activityText(row.terminal)}</span>}
              {row.detail !== null && <span className="small clip block">{T.processDetail(row.detail)}</span>}
              {row.lastAt !== null && <span className="small">{T.strip.lastUpdate(T.time(row.lastAt))}</span>}
            </span>
            <span className={`st ${row.status}`}>
              <i aria-hidden="true">{STATUS_ICON[row.status]}</i>
              {STATUS[row.status]}
            </span>
          </button>
        </li>
      ))}
    </ul>
  )
  // One agent: its row is always there, with nothing to fold.
  const direct = isDirect(team.team)
  return (
    <section className={direct ? "strip direct" : "strip"} aria-label={words.strip.region}>
      {direct && list}
      <div className="striphead">
        {!direct && (
          <button className="fold grow" aria-expanded={open} onClick={() => setChoice(!open)}>
            <span>{T.strip.summary(rows.length, waiting)}</span>
            <span className="sr">{open ? T.strip.collapse : T.strip.expand}</span>
          </button>
        )}
        {team.team.status === "active" && (
          <button className="btn sm danger" onClick={() => setConfirming(true)}>
            {words.strip.stopAll}
          </button>
        )}
      </div>
      {!direct && open && list}
      <ConfirmStop
        open={confirming}
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false)
          void act({ _tag: "StopTeam" })
        }}
      />
    </section>
  )
}
