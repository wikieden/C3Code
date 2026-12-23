/** Tasks, grouped only by what they need (ui-design 2), and whether each agent can run. */
import type { HookInfo } from "@c3code/contracts"
import { useApp } from "../app/App.tsx"
import { allSaved, isDirect, mainOf, pendingItems } from "../model/team.ts"
import { PROVIDER_NAME, T, wordsOf } from "../text/zh.ts"

export function Sidebar({
  open,
  current,
  onClose,
}: {
  readonly open: boolean
  readonly current: string | null
  readonly onClose: () => void
}) {
  const { state, openTeam, team, now } = useApp()
  const rows = [...state.teams.values()]
    .filter((t) => t.team.exists)
    .map((t) => {
      const waiting = pendingItems(t.team, t.entries, now).length
      const active = t.team.status === "active" || t.team.status === "stopping"
      // A direct task goes on for as long as the user talks to it; saved and quiet, it is done for now.
      const finished = isDirect(t.team)
        ? allSaved(t.team) && mainOf(t.team)?.turn === null
        : t.team.git?.save?.status === "saved" ||
          (t.team.git === null && t.team.review !== null && Object.values(t.team.agents).every((a) => a.turn === null))
      return { t, waiting, group: waiting > 0 ? "needs" : active && !finished ? "active" : "recent" }
    })
  const group = (name: string, label: string) => {
    const list = rows.filter((r) => r.group === name)
    if (list.length === 0) return null
    return (
      <>
        <h2 className="group">{label}</h2>
        {list.map(({ t, waiting }) => (
          <button
            key={t.id}
            className="row"
            aria-current={t.id === current ? "page" : undefined}
            onClick={() => openTeam(t.id)}
          >
            <span className="grow clip">{t.team.goal}</span>
            {!isDirect(t.team) && <span className="tag">{T.direct.teamTag}</span>}
            {waiting > 0 && (
              <span className="badge" aria-label={`${waiting} 项等你处理`}>
                {waiting}
              </span>
            )}
          </button>
        ))}
      </>
    )
  }
  return (
    <nav className={`side${open ? " open" : ""}`} aria-label="任务">
      <div className="brand">{T.appName}</div>
      <button className="row" aria-current={current === null ? "page" : undefined} onClick={() => openTeam(null)}>
        <span aria-hidden="true">＋</span> {T.newTask}
      </button>
      {group("needs", T.groups.needsYou)}
      {group("active", T.groups.active)}
      {group("recent", T.groups.recent)}
      <div className="project">
        {team?.team.git?.base != null && (
          <p>
            {T.project}：{wordsOf(team.team).projectBase} <code>{team.team.git.base.slice(0, 7)}</code>
          </p>
        )}
        <h2 className="group flush">{T.agents}</h2>
        <ul className="avail">
          {state.providers.map((p) => (
            <li key={p.provider}>
              <span>{PROVIDER_NAME[p.provider]}</span>{" "}
              <span className={p.available ? "ok" : "warnText"}>{p.available ? T.available : T.unavailable}</span>
              {!p.available && p.unavailableReason !== null && (
                <span className="small block">{T.unavailableReason[p.unavailableReason]}</span>
              )}
            </li>
          ))}
        </ul>
        {state.hooks.length > 0 && (
          <>
            <h2 className="group flush">{T.hooks.heading}</h2>
            <ul className="avail">
              {state.hooks.map((info) => (
                <HookRow key={info.provider} info={info} />
              ))}
            </ul>
          </>
        )}
      </div>
      {open && (
        <button className="sr" onClick={onClose}>
          关闭任务列表
        </button>
      )}
    </nav>
  )
}

/** O7: one CLI's hook, and what can be done about it. Nothing changes before its dialog is confirmed. */
function HookRow({ info }: { readonly info: HookInfo }) {
  const { openHooks } = useApp()
  const { provider, setup } = info
  const name = PROVIDER_NAME[provider]
  return (
    <li data-hook={provider} data-setup={setup}>
      <span>{name}</span> <span className={setup === "installed" ? "ok" : "warnText"}>{T.hooks.setup[setup]}</span>
      <span className="hookActs">
        {T.hooks.actions[setup].map((action) => (
          <button
            key={action}
            className="btn sm"
            aria-label={T.hooks.actionOn(setup, action, name)}
            onClick={() => openHooks(provider, action)}
          >
            {T.hooks.action(setup, action)}
          </button>
        ))}
      </span>
    </li>
  )
}
