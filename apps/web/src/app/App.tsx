/**
 * The page: tasks on the left, the conversation in the middle with the pending items, the
 * team strip and the message box above it, and one optional panel on the right
 * (ui-design section 2).
 */
import type { HookAction, Provider, ProviderInfo, UserCommand } from "@c3code/contracts"
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react"
import { newRequestId, type Backend, type CommandOutcome } from "../data/backend.ts"
import type { State, Store, TeamState } from "../data/store.ts"
import { useAnnounce } from "../a11y/live.tsx"
import { Composer } from "../components/Composer.tsx"
import { HookDialog, type HookRequest } from "../components/HookDialog.tsx"
import { Panel, type PanelView } from "../components/Panel.tsx"
import { Sidebar } from "../components/Sidebar.tsx"
import { Stream } from "../components/Stream.tsx"
import { Strip } from "../components/Strip.tsx"
import { Tray } from "../components/Tray.tsx"
import { Welcome } from "../components/Welcome.tsx"
import { nextActivityChange } from "../model/activity.ts"
import { directChanges, isDirect, mainOf, pendingItems } from "../model/team.ts"
import { T } from "../text/zh.ts"
import { useNow } from "./useNow.ts"

export interface AppApi {
  readonly state: State
  readonly teamId: string | null
  readonly backend: Backend
  readonly team: TeamState | null
  readonly providers: ReadonlyArray<ProviderInfo>
  /** The time what is shown depends on (O4: how long a terminal's question has been open). */
  readonly now: number
  /** Sends one user command for the open team. Announces a refusal. */
  readonly act: (
    command: UserCommand | { readonly _tag: "RecheckAgent"; readonly agentId: string },
  ) => Promise<CommandOutcome>
  readonly create: (teamId: string, command: UserCommand) => Promise<CommandOutcome>
  readonly openPanel: (view: PanelView, opener?: HTMLElement | null) => void
  readonly closePanel: () => void
  readonly openTeam: (teamId: string | null) => void
  /** O7: shows what installing or removing the hook would change, and asks. */
  readonly openHooks: (provider: Provider, action: HookAction) => void
  /** Items the user has acknowledged that the server keeps no state for (local only). */
  readonly dismissed: ReadonlySet<string>
  readonly dismiss: (id: string) => void
  readonly focusComposer: () => void
  /** v0.1.2: how the next new task is done. */
  readonly newMode: NewMode
  readonly setNewMode: (mode: NewMode) => void
}
export type NewMode = "direct" | "team"

const AppContext = createContext<AppApi | null>(null)
export const useApp = (): AppApi => {
  const api = useContext(AppContext)
  if (api === null) throw new Error("useApp outside App")
  return api
}

const teamFromHash = () => new URLSearchParams(location.hash.slice(1)).get("team")

export function App({ store, scenes }: { readonly store: Store; readonly scenes: ReadonlyArray<string> | null }) {
  const state = useSyncExternalStore(store.subscribe, store.getState)
  const announce = useAnnounce()
  const [teamId, setTeamId] = useState<string | null>(
    () => teamFromHash() ?? (import.meta.env.DEV && scenes !== null ? initialMockTeam() : null),
  )
  const [panel, setPanel] = useState<PanelView | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set())
  const [newMode, setNewMode] = useState<NewMode>("direct")
  const [hooks, setHooks] = useState<HookRequest | null>(null)
  const opener = useRef<HTMLElement | null>(null)
  const composerRef = useRef<HTMLTextAreaElement | null>(null)
  const team = teamId === null ? null : (state.teams.get(teamId) ?? null)
  const now = useNow((at) =>
    nextActivityChange(
      [...state.teams.values()].map((t) => t.team),
      at,
    ),
  )

  useEffect(() => {
    const onHash = () => setTeamId(teamFromHash())
    addEventListener("hashchange", onHash)
    return () => removeEventListener("hashchange", onHash)
  }, [])

  const openTeam = useCallback((id: string | null) => {
    setPanel(null)
    setMenuOpen(false)
    history.replaceState(null, "", id === null ? location.pathname + location.search : `#team=${id}`)
    setTeamId(id)
  }, [])

  const closePanel = useCallback(() => {
    // Focus goes back to where the panel was opened from (ui-design section 5), before the
    // panel goes, so it is never left on nothing.
    const back = opener.current
    opener.current = null
    if (back?.isConnected === true) back.focus()
    setPanel(null)
  }, [])

  const api = useMemo<AppApi>(
    () => ({
      state,
      teamId,
      backend: store.backend,
      team,
      providers: state.providers,
      now,
      act: async (command) => {
        if (teamId === null) return { ok: false, reason: "no team" }
        const outcome = await store.command({ teamId, requestId: newRequestId(), command })
        if (!outcome.ok) announce(T.live.failed(outcome.reason))
        return outcome
      },
      create: async (id, command) => {
        const outcome = await store.command({ teamId: id, requestId: newRequestId(), command })
        if (outcome.ok) openTeam(id)
        else announce(T.live.failed(outcome.reason))
        return outcome
      },
      openPanel: (view, from) => {
        opener.current = from ?? (document.activeElement as HTMLElement | null)
        setPanel(view)
      },
      closePanel,
      openTeam,
      openHooks: (provider, action) => setHooks({ provider, action }),
      dismissed,
      dismiss: (id) => setDismissed((d) => new Set([...d, id])),
      focusComposer: () => composerRef.current?.focus(),
      newMode,
      setNewMode,
    }),
    [state, team, now, teamId, store, announce, openTeam, closePanel, dismissed, newMode],
  )

  // Esc closes a panel or the task list. It never stops an agent (ui-design section 5).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return
      if (document.querySelector("dialog[open]") !== null) return
      if (panel !== null) {
        event.preventDefault()
        closePanel()
      } else if (menuOpen) {
        event.preventDefault()
        setMenuOpen(false)
      }
    }
    addEventListener("keydown", onKey)
    return () => removeEventListener("keydown", onKey)
  }, [panel, menuOpen, closePanel])

  const pending = team === null ? [] : pendingItems(team.team, team.entries, now, dismissed)
  const direct = team !== null && isDirect(team.team)

  return (
    <AppContext.Provider value={api}>
      <div className={`app${panel === null ? "" : " panel-open"}`}>
        <Sidebar open={menuOpen} current={teamId} onClose={() => setMenuOpen(false)} />
        <div className="backdrop" onClick={() => setMenuOpen(false)} />
        <main className="main" aria-busy={state.connection === "loading"}>
          <div className="top">
            <button
              className="btn icon plain"
              id="menu"
              aria-label="任务列表"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((o) => !o)}
            >
              ☰
            </button>
            <h1 className="grow clip">{team === null ? T.newTask : team.team.goal}</h1>
            {team !== null && !direct && <LeadState team={team} />}
            {direct && (
              <button className="btn sm" onClick={(e) => api.openPanel({ kind: "merged" }, e.currentTarget)}>
                {T.direct.count(directChanges(team.team).length)}
              </button>
            )}
            {team !== null && !direct && (
              <button className="btn sm" onClick={(e) => api.openPanel({ kind: "messages" }, e.currentTarget)}>
                {T.panel.messages}
              </button>
            )}
            {import.meta.env.DEV && scenes !== null && <ScenePicker scenes={scenes} />}
          </div>
          <ConnectionNote connection={state.connection} />
          <div className="scroll" id="scroll">
            <div className="col">{team === null ? <Welcome /> : <Stream />}</div>
          </div>
          <div className="dock">
            <div className="col">
              <div className="above">
                {team !== null && <Tray items={pending} />}
                {team !== null && <Strip pendingCount={pending.length} />}
              </div>
              <Composer ref={composerRef} />
            </div>
          </div>
        </main>
        {panel !== null && team !== null && <Panel view={panel} />}
        <HookDialog request={hooks} onClose={() => setHooks(null)} onApplied={() => void store.reloadHooks()} />
      </div>
    </AppContext.Provider>
  )
}

function LeadState({ team }: { readonly team: TeamState }) {
  const lead = mainOf(team.team)
  if (lead === undefined) return null
  const busy = lead.turn !== null
  return <span className="small">{busy ? "主 agent 正在工作" : "主 agent 在等待"}</span>
}

function ConnectionNote({ connection }: { readonly connection: State["connection"] }) {
  if (connection === "live") return null
  const text =
    connection === "loading"
      ? T.connection.loading
      : connection === "reconnecting"
        ? T.connection.reconnecting
        : connection === "session-expired"
          ? T.connection.sessionExpired
          : T.connection.error
  return (
    <p className={`banner ${connection}`} role={connection === "session-expired" ? "alert" : undefined}>
      {text}
    </p>
  )
}

/** Development only: switch the simulated scene. Not in the built app. */
function ScenePicker({ scenes }: { readonly scenes: ReadonlyArray<string> }) {
  const current = new URLSearchParams(location.search).get("scene") ?? "empty"
  return (
    <label className="demo">
      <span>模拟场景</span>
      <select
        aria-label="模拟场景（只在开发时有）"
        value={current}
        onChange={(e) => {
          const params = new URLSearchParams(location.search)
          params.set("scene", e.target.value)
          location.assign(`${location.pathname}?${params.toString()}`)
        }}
      >
        {scenes.map((s) => (
          <option key={s} value={s}>
            {s}
          </option>
        ))}
      </select>
    </label>
  )
}

const initialMockTeam = (): string | null => {
  const scene = new URLSearchParams(location.search).get("scene")
  const hook = (window as { c3mock?: { team: string } }).c3mock
  return scene === null || scene === "empty" || hook === undefined ? null : hook.team
}
