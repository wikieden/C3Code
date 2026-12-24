/**
 * v0.1.2: a direct task (DIRECT-TASK-DESIGN.md). What the repository's check says, the changes
 * since the task started, saving them to a branch again and again, and making a team of them.
 * The changes and the save are at the end of the conversation, and stay there between saves.
 */
import type { SaveReasonId, Team } from "@c3code/contracts"
import { saveReasonId } from "@c3code/contracts"
import { directUnsavable, notStartable } from "@c3code/core/direct"
import { type RefObject, useEffect, useId, useMemo, useRef, useState } from "react"
import { useAnnounce } from "../a11y/live.tsx"
import { useApp } from "../app/App.tsx"
import { newTeamId } from "../data/store.ts"
import {
  allSaved,
  blocked,
  branchName,
  choices,
  commitMessage,
  directChanges,
  lastChangeRequest,
  leadNotices,
} from "../model/team.ts"
import { PROVIDER_NAME, T, wordsOf } from "../text/zh.ts"
import { RuntimeSelect } from "./Composer.tsx"
import { useModal } from "./Dialog.tsx"
import { Notices } from "./Notices.tsx"
import { BRANCH, NewFiles } from "./SaveFields.tsx"

/** The repository's warnings. They do not hold the task back, so there is nothing to tick. */
export function RepoWarnings({ team }: { readonly team: Team }) {
  const warnings = team.git?.inspection?.warnings ?? []
  if (warnings.length === 0) return null
  return (
    <section className="note" aria-label={T.direct.warnings} data-warnings>
      <ul className="files">
        {warnings.map((w, i) => (
          <li key={i} data-warning={w.kind}>
            {T.warning[w.kind]}
          </li>
        ))}
      </ul>
    </section>
  )
}

/** A team that starts from a direct task: which one, and the way back to it. */
export function StartedFrom({ team }: { readonly team: Team }) {
  const { state, openTeam } = useApp()
  const { from } = team
  if (from === undefined) return null
  const source = state.teams.get(from.team)
  return (
    <div className="record" data-from={from.team}>
      <span aria-hidden="true">↳</span>
      <span>
        {T.direct.startedFrom(source?.team.goal ?? from.team)}{" "}
        {source !== undefined && (
          <button className="btn sm" onClick={() => openTeam(from.team)}>
            {T.direct.openSource}
          </button>
        )}
      </span>
    </div>
  )
}

/** Why the changes cannot be saved now, in words, or null. */
const waiting = (team: Team): string | null => {
  if (team.git === null || allSaved(team)) return null
  const reason = directUnsavable(team, team.git)
  if (reason === null) return null
  const id: SaveReasonId | null = saveReasonId(reason)
  return (id === null ? undefined : T.direct.why[id]) ?? T.save.reason(reason, "")
}

export function DirectChanges({ teamId, team }: { readonly teamId: string; readonly team: Team }) {
  const { openPanel } = useApp()
  const [converting, setConverting] = useState(false)
  const [elsewhere, setElsewhere] = useState(false)
  const savedLine = useRef<HTMLDivElement>(null)
  const id = useId()
  const { git } = team
  const commit = git?.merge.commit ?? null
  const saved = allSaved(team)
  const save = git?.save ?? null
  const announce = useAnnounce()
  const field = useRef<HTMLInputElement>(null)
  // The save the user asked for here (the server numbers them), until its outcome is known. Kept
  // here, not in the form: the form goes away when its save is done.
  const asked = useRef<number | null>(null)
  useEffect(() => {
    if (!saved) setElsewhere(false)
  }, [saved, commit])
  useEffect(() => {
    if (asked.current === null || save === null || save.request <= asked.current || save.status === "requested") return
    asked.current = null
    if (save.status === "saved") {
      announce(T.save.done(save.branch))
      setElsewhere(false)
      savedLine.current?.focus()
      return
    }
    const why =
      save.status === "failed"
        ? `${T.save.failed}${T.save.reason(save.detail ?? "", save.branch)}`
        : `${T.save.uncertain}${save.branch}`
    announce(why)
    field.current?.focus()
  }, [save, announce])
  if (git === null) return <p className="small">{wordsOf(team).panel.noRepo}</p>
  const changed = directChanges(team)
  // Nothing yet, and nothing was saved before: the conversation says all there is.
  if (changed.length === 0 && git.saved === undefined) return null
  const convertible = commit !== null && notStartable(team, commit) === null
  return (
    <section className="card" aria-labelledby={`${id}-t`} data-changes={changed.length}>
      <header>
        <h2 id={`${id}-t`} className="grow">
          {T.direct.title} · {T.direct.files(changed.length)} <span className="tag">{T.stream.unverified}</span>
        </h2>
        <button className="btn sm" onClick={(e) => openPanel({ kind: "merged" }, e.currentTarget)}>
          {T.direct.open}
        </button>
      </header>
      <div className="body">
        {saved && (
          <div className="record" data-saved={git.saved!.branch} ref={savedLine} tabIndex={-1}>
            <span aria-hidden="true">✓</span>
            <span>
              {T.save.done(git.saved!.branch)} {T.direct.savedAll}
              {git.save?.moved === true && <span className="block small">{T.direct.moved}</span>}
            </span>
          </div>
        )}
        {saved && !elsewhere ? (
          <button className="btn sm self-start" onClick={() => setElsewhere(true)}>
            {T.direct.saveElsewhere}
          </button>
        ) : (
          <Save teamId={teamId} team={team} asked={asked} field={field} />
        )}
      </div>
      {convertible && (
        <footer>
          <button className="btn" onClick={() => setConverting(true)}>
            {T.direct.toTeam}
          </button>
        </footer>
      )}
      <ToTeam open={converting} teamId={teamId} team={team} onClose={() => setConverting(false)} />
    </section>
  )
}

/** The branch, the new files and the button. The next save goes to the same branch by default. */
function Save({
  teamId,
  team,
  asked,
  field,
}: {
  readonly teamId: string
  readonly team: Team
  readonly asked: RefObject<number | null>
  readonly field: RefObject<HTMLInputElement | null>
}) {
  const { act, state } = useApp()
  const git = team.git!
  const { save, saved, merge } = git
  const [typed, setTyped] = useState<string | null>(null)
  const [written, setWritten] = useState<string | null>(null)
  const [error, setError] = useState<"branch" | "new" | "message" | null>(null)
  const [busy, setBusy] = useState(false)
  const id = useId()
  const { newFiles } = merge
  // Confirmed for this list only: a later turn may add more.
  const list = newFiles.join("\0")
  const [seen, setSeen] = useState<string | null>(null)
  const entries = state.teams.get(teamId)?.entries
  const suggested = useMemo(() => {
    const last = lastChangeRequest(team, entries ?? [])
    const request = last?.text ?? team.goal
    const taken = [...state.teams.values()].flatMap((t) => (t.id === teamId ? [] : (t.team.git?.save?.branch ?? [])))
    const day = last?.at == null ? new Date() : new Date(last.at)
    return { message: commitMessage(request), branch: branchName(request, directChanges(team), day, taken) }
  }, [team, teamId, entries, state.teams])
  // The user's own words stay; otherwise both follow what changed last.
  const branch = typed ?? saved?.branch ?? suggested.branch
  const message = written ?? suggested.message
  // Everything is saved already: another branch gets the same commits, so there is none to describe.
  const describes = !allSaved(team)
  const why = waiting(team)
  const stop = blocked(team)
  const submit = async () => {
    if (!BRANCH.test(branch.trim())) return setError("branch")
    if (newFiles.length > 0 && seen !== list) return setError("new")
    if (describes && message.trim() === "") return setError("message")
    setBusy(true)
    asked.current = save?.request ?? 0
    const outcome = await act({
      _tag: "SaveResult",
      branch: branch.trim(),
      newFiles,
      ...(describes ? { message: message.trim() } : {}),
    })
    // A refused request has no outcome to wait for; the refusal was already announced.
    if (!outcome.ok) asked.current = null
    setBusy(false)
  }
  return (
    <>
      {!merge.newFilesComplete && <p className="note">{T.save.tooManyNew}</p>}
      {newFiles.length > 0 && merge.newFilesComplete && (
        <NewFiles
          title={T.direct.newFiles}
          files={newFiles}
          seen={seen === list}
          missing={error === "new"}
          onChange={(yes) => {
            setSeen(yes ? list : null)
            setError(null)
          }}
        />
      )}
      {save?.status === "requested" && (
        <p className="note" role="status">
          {T.save.saving(save.branch)}
        </p>
      )}
      {save?.status === "failed" && (
        <p className="note bad" data-save="failed">
          {T.save.failed} {T.save.reason(save.detail ?? "", save.branch)}
        </p>
      )}
      {save?.status === "uncertain" && (
        <p className="note bad">
          {T.save.uncertain} <code>{save.branch}</code>
        </p>
      )}
      {describes && (
        <>
          <label htmlFor={`${id}-m`}>{T.direct.message}</label>
          <textarea
            id={`${id}-m`}
            className="field"
            rows={Math.min(6, Math.max(2, message.split("\n").length))}
            maxLength={4000}
            value={message}
            aria-invalid={error === "message"}
            aria-describedby={error === "message" ? `${id}-me` : undefined}
            onChange={(e) => {
              setWritten(e.target.value)
              setError(null)
            }}
          />
          {error === "message" && (
            <p className="err" id={`${id}-me`} role="alert">
              {T.direct.messageRequired}
            </p>
          )}
        </>
      )}
      <label htmlFor={`${id}-b`}>{T.direct.branch}</label>
      <input
        id={`${id}-b`}
        ref={field}
        className="field"
        value={branch}
        aria-invalid={error === "branch"}
        aria-describedby={`${error === "branch" ? `${id}-be ` : ""}${id}-n`}
        onChange={(e) => {
          setTyped(e.target.value)
          setError(null)
        }}
      />
      {error === "branch" && (
        <p className="err" id={`${id}-be`} role="alert">
          {T.save.branchInvalid}
        </p>
      )}
      <p className="small" id={`${id}-n`}>
        {saved === undefined ? T.direct.note : T.direct.again(saved.branch)}
      </p>
      {why !== null && (
        <p className="small" data-why>
          {why}
        </p>
      )}
      <button
        className="btn primary self-start"
        disabled={
          busy ||
          stop ||
          why !== null ||
          git.blocked !== null ||
          team.effects.length > 0 ||
          !merge.newFilesComplete ||
          branch.trim() === "" ||
          save?.status === "requested"
        }
        onClick={() => void submit()}
      >
        {T.direct.save}
      </button>
    </>
  )
}

/** Makes a new team that starts from the changes shown now. This task stays as it is. */
function ToTeam({
  open,
  teamId,
  team,
  onClose,
}: {
  readonly open: boolean
  readonly teamId: string
  readonly team: Team
  readonly onClose: () => void
}) {
  const { providers, create } = useApp()
  const dialog = useModal(open)
  const id = useId()
  const [goal, setGoal] = useState(team.goal)
  const [pick, setPick] = useState<string | null>(null)
  const [terminal, setTerminal] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const leads = choices(providers, "lead").filter((c) => c.allowed)
  const lead = leads.find((c) => c.entry.provider === pick) ?? leads[0]
  const inTerminal = lead?.entry.terminal === true && terminal
  const commit = team.git?.merge.commit ?? null
  const submit = async () => {
    if (goal.trim() === "") return setError(T.direct.teamGoalRequired)
    if (lead === undefined || commit === null) return
    setBusy(true)
    const outcome = await create(newTeamId(), {
      _tag: "CreateTeam",
      goal: goal.trim(),
      lead: lead.entry.provider,
      ...(inTerminal ? { leadRuntime: "terminal" as const } : {}),
      from: { team: teamId, commit },
    })
    setBusy(false)
    if (outcome.ok) onClose()
    else setError(T.live.failed(T.save.reason(outcome.reason, "")))
  }
  return (
    <dialog
      ref={dialog}
      className="wide"
      aria-labelledby={`${id}-t`}
      aria-describedby={`${id}-d`}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
    >
      <h2 id={`${id}-t`}>{T.direct.teamTitle}</h2>
      <div className="stack">
        <p id={`${id}-d`}>{T.direct.teamBody}</p>
        {team.agents.agent?.turn != null && <p className="note">{T.direct.teamWorking}</p>}
        <label htmlFor={`${id}-g`}>{T.direct.teamGoal}</label>
        <textarea
          id={`${id}-g`}
          className="field"
          rows={4}
          maxLength={4000}
          value={goal}
          aria-invalid={error !== null}
          aria-describedby={error === null ? undefined : `${id}-e`}
          onChange={(e) => {
            setGoal(e.target.value)
            setError(null)
          }}
        />
        {error !== null && (
          <p className="err" id={`${id}-e`} role="alert">
            {error}
          </p>
        )}
        <div className="row-acts">
          <label className="small">
            {T.leadLabel}{" "}
            <select value={lead?.entry.provider ?? ""} onChange={(e) => setPick(e.target.value)}>
              {leads.map((c) => (
                <option key={c.entry.provider} value={c.entry.provider}>
                  {PROVIDER_NAME[c.entry.provider]}
                </option>
              ))}
            </select>
          </label>
          {lead?.entry.terminal === true && (
            <RuntimeSelect
              label={T.runtime.of(T.leadLabel)}
              terminal={terminal}
              onChange={setTerminal}
              data="team-lead"
            />
          )}
        </div>
        <Notices lines={leadNotices(lead?.entry, inTerminal)} id={`${id}-n`} />
      </div>
      <div className="acts">
        <button className="btn" onClick={onClose}>
          {T.confirmStop.cancel}
        </button>
        <button className="btn primary" disabled={busy || lead === undefined} onClick={() => void submit()}>
          {T.direct.teamCreate}
        </button>
      </div>
    </dialog>
  )
}
