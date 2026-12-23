/**
 * The interface's copy of what the server knows, kept current (M7 plan 2.1):
 *
 *   - each team: `GetTeam` for the snapshot, then `WatchTeam` from the first event so the
 *     decision record has the whole log; every new event fetches the snapshot again, so the
 *     server's rules are never re-implemented here;
 *   - a dropped connection resubscribes from the last event and fetches the once-loaded data
 *     (providers, the team list) again, keeping everything already shown;
 *   - before each retry the session is checked outside the RPC connection (which keeps
 *     retrying a refused upgrade on its own); a session the server no longer knows (401) is
 *     not retried: the user must open again;
 *   - a retry that gets no answer within RESUME_TIMEOUT_MS counts as another drop;
 *   - the merged changes (M6 `GetChanges`) are read again only when the merged result or
 *     the conflict changed, since they are read from the repository each time.
 */
import type { ChangesView, HookInfo, ProviderInfo, Team } from "@c3code/contracts"
import type { Backend, CommandOutcome, Entry, Request } from "./backend.ts"

export type Connection = "loading" | "live" | "reconnecting" | "session-expired" | "error"

export interface TeamState {
  readonly id: string
  readonly seq: number
  readonly team: Team
  readonly entries: ReadonlyArray<Entry>
  /** The merged result's changes and the conflict's versions; null until there are some. */
  readonly changes: ChangesView | null
}

export interface State {
  readonly connection: Connection
  readonly providers: ReadonlyArray<ProviderInfo>
  /** O7: whether C3Code's hook is installed, for each CLI that can run in a terminal. */
  readonly hooks: ReadonlyArray<HookInfo>
  readonly teams: ReadonlyMap<string, TeamState>
}

const RETRY_MS = 1_500
const RESUME_TIMEOUT_MS = 10_000

const within = <A>(promise: Promise<A>, ms: number): Promise<A> =>
  new Promise((done, fail) => {
    const timer = setTimeout(() => fail(new Error("no answer")), ms)
    promise.then(
      (value) => (clearTimeout(timer), done(value)),
      (error: unknown) => (clearTimeout(timer), fail(error)),
    )
  })

export class Store {
  private state: State = { connection: "loading", providers: [], hooks: [], teams: new Map() }
  private readonly listeners = new Set<() => void>()
  private readonly unwatch = new Map<string, () => void>()
  private readonly refreshing = new Map<string, Promise<void>>()
  private readonly again = new Set<string>()
  /** Which merged result and conflict each team's changes were read for. */
  private readonly changesFor = new Map<string, string>()
  private retry: ReturnType<typeof setTimeout> | null = null
  private closed = false

  readonly backend: Backend

  constructor(backend: Backend) {
    this.backend = backend
  }

  // ---- for React (useSyncExternalStore) ----------------------------------------------

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  readonly getState = () => this.state

  private set(patch: Partial<State>) {
    this.state = { ...this.state, ...patch }
    for (const listener of this.listeners) listener()
  }

  private setTeam(id: string, patch: Partial<TeamState>) {
    const before = this.state.teams.get(id)
    if (before === undefined && patch.team === undefined) return
    const teams = new Map(this.state.teams)
    teams.set(id, { id, seq: 0, entries: [], changes: null, ...before, ...patch } as TeamState)
    this.set({ teams })
  }

  // ---- loading ------------------------------------------------------------------------------

  async start(): Promise<void> {
    try {
      const [providers, hooks, ids] = await this.once()
      this.set({ providers, hooks })
      await Promise.all(ids.map((id) => this.follow(id)))
      if (this.state.connection !== "session-expired") this.set({ connection: "live" })
    } catch {
      this.lost({ _tag: "error" })
    }
  }

  /** What is loaded once, and again after a drop. */
  private once() {
    return Promise.all([this.backend.listProviders(), this.backend.listHooks(), this.backend.listTeams()])
  }

  /** O7: looks at the CLIs' settings again, after the user changed them. A lost connection reloads them anyway. */
  async reloadHooks(): Promise<void> {
    const hooks = await this.backend.listHooks().catch(() => null)
    if (hooks !== null) this.set({ hooks })
  }

  close(): void {
    this.closed = true
    for (const stop of this.unwatch.values()) stop()
    this.unwatch.clear()
    if (this.retry !== null) clearTimeout(this.retry)
  }

  /** Starts showing a team: its snapshot now, and every event as it is committed. */
  private async follow(id: string): Promise<void> {
    this.unwatch.get(id)?.()
    await this.refresh(id)
    const known = this.state.teams.get(id)
    const entries = known?.entries ?? []
    const after = entries.at(-1)?.seq ?? 0
    const stop = this.backend.watchTeam(
      id,
      after,
      (entry) => {
        const current = this.state.teams.get(id)
        if (current === undefined || current.entries.some((e) => e.seq === entry.seq)) return
        this.setTeam(id, { entries: [...current.entries, entry] })
        this.refreshLater(id)
      },
      (end) => {
        if (this.closed || this.unwatch.get(id) !== stop) return
        this.unwatch.delete(id)
        this.lost(end)
      },
    )
    this.unwatch.set(id, stop)
  }

  /** Fetches a team's snapshot (and its changes when they moved). Calls that arrive meanwhile run once after. */
  refresh(id: string): Promise<void> {
    const running = this.refreshing.get(id)
    if (running !== undefined) {
      this.again.add(id)
      return running
    }
    const run = (async () => {
      try {
        const snapshot = await this.backend.getTeam(id)
        this.setTeam(id, { seq: snapshot.seq, team: snapshot.team })
        const key = changesKey(snapshot.team)
        if (key !== null && this.changesFor.get(id) !== key) {
          const changes = await this.backend.getChanges(id)
          this.changesFor.set(id, key)
          this.setTeam(id, { changes })
        }
      } finally {
        this.refreshing.delete(id)
        if (this.again.delete(id)) this.refreshLater(id)
      }
    })()
    this.refreshing.set(id, run)
    return run
  }

  /** A refresh nobody waits for. When it fails, the view would stay old, so everything is loaded again. */
  private refreshLater(id: string): void {
    this.refresh(id).catch(this.failed)
  }

  private readonly failed = () => this.lost({ _tag: "error" })

  private lost(end: { readonly _tag: "closed" | "session" | "error" }) {
    if (this.closed) return
    if (end._tag === "session") {
      for (const stop of this.unwatch.values()) stop()
      this.unwatch.clear()
      return this.set({ connection: "session-expired" })
    }
    if (this.state.connection === "session-expired" || this.retry !== null) return
    this.set({ connection: "reconnecting" })
    this.retry = setTimeout(() => {
      this.retry = null
      for (const stop of this.unwatch.values()) stop()
      this.unwatch.clear()
      void this.resume()
    }, RETRY_MS)
  }

  /** After a drop: the once-loaded data again, then every team from its last event. */
  private async resume(): Promise<void> {
    const session = await this.backend.session()
    if (session === "gone") return this.lost({ _tag: "session" })
    if (session === "unreachable") return this.lost({ _tag: "error" })
    try {
      const [providers, hooks, ids] = await within(this.once(), RESUME_TIMEOUT_MS)
      this.set({ providers, hooks })
      const all = new Set([...ids, ...this.state.teams.keys()])
      await Promise.all([...all].map((id) => this.follow(id)))
      if (this.state.connection === "reconnecting") this.set({ connection: "live" })
    } catch {
      this.lost({ _tag: "error" })
    }
  }

  // ---- the user's actions ---------------------------------------------------------------

  async command(request: Request): Promise<CommandOutcome> {
    let outcome: CommandOutcome
    try {
      outcome = await this.backend.command(request)
    } catch {
      outcome = { ok: false, reason: "connection" }
    }
    const starts = request.command._tag === "CreateTeam" || request.command._tag === "StartDirect"
    if (outcome.ok && starts) await this.follow(request.teamId).catch(this.failed)
    else if (this.state.teams.has(request.teamId)) this.refreshLater(request.teamId)
    return outcome
  }
}

/** What the changes depend on: the merged commit and the conflict. Null when there is nothing to read. */
const changesKey = (team: Team): string | null => {
  const merge = team.git?.merge
  if (merge === undefined || (merge.commit === null && merge.conflict === null)) return null
  return `${merge.commit}:${merge.conflict?.taskId ?? ""}:${merge.conflict?.at ?? ""}`
}

/** A new team id, in the contracts' `Id` pattern. */
export const newTeamId = () =>
  `t-${Date.now().toString(36)}-${Math.floor(Math.random() * 36 ** 4)
    .toString(36)
    .padStart(4, "0")}`
