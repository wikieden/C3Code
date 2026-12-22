/**
 * The conversation: the goal, the plans, the user's messages, results, the review, and a
 * one-line record of each decision. Agent words are quoted with who said them; C3Code's own
 * words never call a result verified (M7 plan 2.6).
 */
import type { GitWarningKind, Plan, Provider, Team } from "@c3code/contracts"
import { useEffect, useId, useRef, useState } from "react"
import { useApp } from "../app/App.tsx"
import {
  agentName,
  blocked,
  choices,
  planNotices,
  terminalChoice,
  streamItems,
  taskTitle,
  withChoices,
  type StreamItem,
} from "../model/team.ts"
import { useAnnounce } from "../a11y/live.tsx"
import { NO_PROCESS_NOTE, PROVIDER_NAME, T } from "../text/zh.ts"
import { RuntimeSelect } from "./Composer.tsx"
import { Notices } from "./Notices.tsx"

export function Stream() {
  const { team } = useApp()
  if (team === null) return null
  const items = streamItems(team.team, team.entries)
  return (
    <div className="stream">
      {items.map((item) => (
        <Item key={`${item.kind}:${item.seq}`} item={item} team={team.team} items={items} />
      ))}
      <Finish />
    </div>
  )
}

const lastTeamSeq = (_team: Team, items: ReadonlyArray<StreamItem>) =>
  items.findLast((i) => i.kind === "team")?.seq ?? -1

function Item({
  item,
  team,
  items,
}: {
  readonly item: StreamItem
  readonly team: Team
  readonly items: ReadonlyArray<StreamItem>
}) {
  switch (item.kind) {
    case "goal":
      return (
        <div className="user" aria-label={T.stream.you}>
          {item.text}
        </div>
      )
    case "user": {
      const to = item.to === null ? undefined : team.agents[item.to]
      return (
        <div className="user" aria-label={T.stream.you}>
          {to !== undefined && <span className="small block">{T.stream.toAgent(agentName(team, to))}</span>}
          {item.text}
          {item.delivery !== "delivered" && (
            <span className="small block">
              {item.delivery === "queued"
                ? T.queue.queued
                : item.delivery === "unknown"
                  ? T.queue.unknown
                  : T.queue.unsent}
            </span>
          )}
        </div>
      )
    }
    case "plan":
      return item.state === "pending" ? (
        <PlanCard version={item.version} plan={item.plan} />
      ) : (
        <details className="card log">
          <summary>
            {item.state === "approved"
              ? T.plan.confirmed(item.version)
              : item.state === "rejected"
                ? T.plan.rejected(item.version)
                : T.plan.version(item.version)}
          </summary>
          <PlanTable plan={item.plan} />
        </details>
      )
    case "decision":
      return <Decision item={item} team={team} />
    case "result": {
      const agent = item.agentId === null ? undefined : team.agents[item.agentId]
      const who = agent === undefined ? item.taskId : agentName(team, agent)
      return (
        <section className="lead">
          <h2 className="by">
            {T.stream.result(taskTitle(team, item.taskId))} <span className="tag">{T.stream.unverified}</span>
          </h2>
          <blockquote className="quote" data-source="agent">
            <span className="by">{T.stream.quote(who)}</span>
            <p>{item.summary}</p>
          </blockquote>
          <p className="small">{T.stream.resultNote}</p>
        </section>
      )
    }
    case "said": {
      const agent = team.agents[item.agentId]
      return (
        <blockquote className="quote said" data-source="agent">
          <span className="by">{agent === undefined ? item.agentId : agentName(team, agent)}</span>
          <p>{item.text}</p>
        </blockquote>
      )
    }
    case "review": {
      const reviewer = team.agents.reviewer
      return (
        <section className="lead">
          <h2 className="by">{T.stream.review}</h2>
          <blockquote className="quote" data-source="agent">
            <span className="by">
              {T.stream.quote(reviewer === undefined ? "审阅 agent" : agentName(team, reviewer))}
            </span>
            <p>{item.summary}</p>
          </blockquote>
          <p className="small">{T.stream.reviewNote}</p>
        </section>
      )
    }
    case "fault": {
      const agent = team.agents[item.agentId]
      return (
        <p className="record bad" role="note">
          <span aria-hidden="true">■</span>
          {T.tray.faultTitle}：
          {T.tray.faultBody(
            agent === undefined ? item.agentId : agentName(team, agent),
            T.fault[item.reason as keyof typeof T.fault] ?? item.reason,
          )}
        </p>
      )
    }
    case "git":
      return (
        <p className="record warn" data-record="git">
          <span aria-hidden="true">⇄</span>
          <span>
            {(item.text.startsWith("unresolved:") ? T.stream.conflictLeft : T.stream.conflictFound)(
              taskTitle(team, item.text.split(":")[1] ?? ""),
            )}
            {item.files.map((f) => (
              <code key={f}> {f}</code>
            ))}
            {item.at !== null && <span className="small"> · {T.time(item.at)}</span>}
          </span>
        </p>
      )
    case "checkpoint":
      return (
        <p className="record" data-record="checkpoint">
          <span aria-hidden="true">ⓘ</span>
          <span>
            {T.stream.checkpointSkipped(taskTitle(team, item.taskId), item.stage, item.reason)}
            {item.at !== null && <span className="small"> · {T.time(item.at)}</span>}
          </span>
        </p>
      )
    case "limit": {
      const agent = team.agents[item.agentId]
      return (
        <p className="record" data-record="limit">
          <span aria-hidden="true">ⓘ</span>
          <span>
            {T.stream.workLimit(agent === undefined ? item.agentId : agentName(team, agent), item.limitMs)}
            {item.at !== null && <span className="small"> · {T.time(item.at)}</span>}
          </span>
        </p>
      )
    }
    case "team":
      return <TeamLine status={item.status} team={team} latest={item.seq === lastTeamSeq(team, items)} />
  }
}

function Decision({ item, team }: { readonly item: Extract<StreamItem, { kind: "decision" }>; readonly team: Team }) {
  const [what, a, b] = item.text.split(":")
  const agent = (id: string | undefined) => (id === undefined ? undefined : team.agents[id])
  const name = (id: string | undefined) => {
    const found = agent(id)
    return found === undefined ? "" : agentName(team, found)
  }
  let text = ""
  if (what === "plan") text = T.stream.planDecided(Number(a), b === "true")
  if (what === "approval") text = `${T.stream.approvalDecided(a === "true")} · ${name(b)}`
  if (what === "answer") text = `${T.stream.answered} · ${name(a)}`
  if (what === "continue") text = T.stream.continued(name(a))
  if (what === "stop-agent") text = T.stream.stoppedAgent(name(a))
  if (what === "outside") text = T.stream.acceptedOutside(taskTitle(team, a ?? ""))
  if (what === "unapproved") text = T.stream.confirmedUnapproved(taskTitle(team, a ?? ""))
  if (what === "rework") text = T.stream.rework(a === "lead" ? "lead" : "user", taskTitle(team, b ?? ""))
  if (what === "resolve") text = T.stream.resolveChosen(a === "agent" ? "agent" : "user")
  if (what === "resolved") text = T.stream.resolved
  if (what === "retry") text = T.stream.retried(a === "true")
  if (what === "save") text = T.stream.saveRequested
  return (
    <p className="record" data-record={what}>
      <span aria-hidden="true">↳</span>
      <span>
        <span className="sr">{T.stream.decisions}：</span>
        {text}
        {item.detail !== null && (
          <>
            {" · "}
            <code>{item.detail}</code>
          </>
        )}
        {item.note !== null && <span className="block">{T.stream.note(item.note)}</span>}
        {item.at !== null && <span className="small"> · {T.time(item.at)}</span>}
      </span>
    </p>
  )
}

function TeamLine({
  status,
  team,
  latest,
}: {
  readonly status: "stopping" | "stopped" | "interrupted" | "active"
  readonly team: Team
  readonly latest: boolean
}) {
  const { act } = useApp()
  const line = useRef<HTMLElement>(null)
  // Stopping removes the button that asked for it. If focus fell to nothing, the newest
  // team line takes it, so a keyboard or screen-reader user lands next to what happened.
  useEffect(() => {
    if (latest && status !== "active" && (document.activeElement === null || document.activeElement === document.body))
      line.current?.focus()
  }, [latest, status])
  if (status === "active") return <p className="record">{T.stream.resumed}</p>
  if (status === "stopping") {
    if (!latest || team.status !== "stopping") return <p className="record">{T.stream.stoppedByYou}</p>
    return (
      <p className="record" data-team-status="stopping" ref={line as never} tabIndex={-1}>
        <span aria-hidden="true">◌</span>
        <span>
          {T.stream.stopping}
          {blocked(team) && <span className="block warnText">{T.stream.stopUnknown}</span>}
        </span>
      </p>
    )
  }
  // A stop or an interruption says only what the check found (ui-design 4.3.1).
  return (
    <div className="record" data-team-status={status} ref={line as never} tabIndex={latest ? -1 : undefined}>
      <span aria-hidden="true">{status === "stopped" ? "■" : "‖"}</span>
      <span>
        {status === "stopped" ? T.stream.stopped : T.stream.interrupted}。{NO_PROCESS_NOTE}
        {latest && status === "stopped" && team.status === "stopped" && (
          <span className="block">
            <button className="btn sm" disabled={blocked(team)} onClick={() => void act({ _tag: "ResumeTeam" })}>
              {T.tray.resume}
            </button>
          </span>
        )}
      </span>
    </div>
  )
}

export function PlanTable({
  plan,
  choose,
}: {
  readonly plan: Plan
  /** On a plan waiting for the user: another agent for a task (M7 3.3). */
  readonly choose?: {
    readonly options: ReadonlyArray<Provider>
    readonly onChange: (taskId: string, provider: Provider) => void
    /** O5-3: chat or terminal, for each agent whose own CLI can run in a terminal here. */
    readonly runtime: {
      readonly can: (provider: Provider) => boolean
      readonly tasks: ReadonlySet<string>
      readonly reviewer: boolean
      readonly onChange: (which: { readonly taskId: string } | "reviewer", terminal: boolean) => void
    }
  }
}) {
  return (
    <div className="tasks">
      {plan.tasks.map((task) => (
        <div className="task" key={task.taskId}>
          <dl className="facts grow">
            <dt>{T.plan.task}</dt>
            <dd>{task.goal}</dd>
            <dt>{T.plan.scope}</dt>
            <dd>
              {task.scope.map((s) => (
                <code key={s}>{s} </code>
              ))}
            </dd>
            <dt>{T.plan.doneWhen}</dt>
            <dd>{task.doneWhen}</dd>
            <dt>{T.plan.agent}</dt>
            <dd>
              {choose === undefined ? (
                PROVIDER_NAME[task.provider]
              ) : (
                <select
                  aria-label={`${T.plan.agent}：${task.goal}`}
                  value={task.provider}
                  onChange={(e) => choose.onChange(task.taskId, e.target.value as Provider)}
                >
                  {[...new Set([task.provider, ...choose.options])].map((p) => (
                    <option key={p} value={p}>
                      {PROVIDER_NAME[p]}
                    </option>
                  ))}
                </select>
              )}
              {choose?.runtime.can(task.provider) === true && (
                <>
                  {" "}
                  <RuntimeSelect
                    label={T.runtime.of(task.goal)}
                    terminal={choose.runtime.tasks.has(task.taskId)}
                    onChange={(terminal) => choose.runtime.onChange({ taskId: task.taskId }, terminal)}
                    data={task.taskId}
                  />
                </>
              )}
            </dd>
          </dl>
        </div>
      ))}
      <div className="task">
        <dl className="facts">
          <dt>{T.plan.reviewer}</dt>
          <dd>
            {plan.reviewer === null ? T.plan.noReviewer : PROVIDER_NAME[plan.reviewer]}
            {plan.reviewer !== null && choose?.runtime.can(plan.reviewer) === true && (
              <>
                {" "}
                <RuntimeSelect
                  label={T.runtime.of(T.plan.reviewer)}
                  terminal={choose.runtime.reviewer}
                  onChange={(terminal) => choose.runtime.onChange("reviewer", terminal)}
                  data="reviewer"
                />
              </>
            )}
          </dd>
        </dl>
      </div>
    </div>
  )
}

function PlanCard({ version, plan }: { readonly version: number; readonly plan: Plan }) {
  const { act, providers, team } = useApp()
  const [changing, setChanging] = useState(false)
  const [note, setNote] = useState("")
  const [error, setError] = useState(false)
  const [busy, setBusy] = useState(false)
  const [chosen, setChosen] = useState<Readonly<Record<string, Provider>>>({})
  const [picked, setPicked] = useState<{ readonly tasks: ReadonlySet<string>; readonly reviewer: boolean }>({
    tasks: new Set(),
    reviewer: false,
  })
  const [seen, setSeen] = useState<ReadonlySet<GitWarningKind>>(new Set())
  const [warningsError, setWarningsError] = useState(false)
  const noteRef = useRef<HTMLTextAreaElement>(null)
  const firstWarning = useRef<HTMLInputElement>(null)
  const id = useId()
  const git = team?.team.git ?? null
  const inspection = git?.inspection?.version === version ? git.inspection : null
  const checking = git !== null && inspection === null
  const refused = inspection?.refused ?? null
  const kinds = [...new Set((inspection?.warnings ?? []).map((w) => w.kind))]
  const workers = choices(providers, "worker").filter((c) => c.allowed)
  const working = withChoices(plan, chosen)
  const inTerminal = terminalChoice(working, picked, providers)
  const anyTerminal = inTerminal.tasks.length > 0 || inTerminal.reviewer
  const decide = async (approve: boolean) => {
    if (!approve && note.trim() === "") {
      setError(true)
      noteRef.current?.focus()
      return
    }
    if (approve && kinds.some((k) => !seen.has(k))) {
      setWarningsError(true)
      firstWarning.current?.focus()
      return
    }
    const changed = Object.fromEntries(
      Object.entries(chosen).filter(([taskId, p]) => plan.tasks.find((t) => t.taskId === taskId)?.provider !== p),
    )
    setBusy(true)
    await act({
      _tag: "DecidePlan",
      version,
      approve,
      note: approve ? null : note.trim(),
      ...(approve && kinds.length > 0 ? { acknowledged: kinds } : {}),
      ...(approve && Object.keys(changed).length > 0 ? { providers: changed } : {}),
      ...(approve && anyTerminal ? { inTerminal } : {}),
    })
    setBusy(false)
  }
  return (
    <section className="card attn" aria-labelledby={`${id}-t`} data-plan={version}>
      <header>
        <h2 id={`${id}-t`} tabIndex={-1}>
          {T.plan.title} · {T.plan.version(version)}
        </h2>
      </header>
      <div className="body">
        <PlanTable
          plan={working}
          choose={{
            options: workers.map((c) => c.entry.provider),
            onChange: (taskId, provider) => setChosen((c) => ({ ...c, [taskId]: provider })),
            runtime: {
              can: (p) => providers.some((e) => e.provider === p && e.terminal),
              tasks: picked.tasks,
              reviewer: picked.reviewer,
              onChange: (which, terminal) =>
                setPicked((now) => {
                  if (which === "reviewer") return { ...now, reviewer: terminal }
                  const tasks = new Set(now.tasks)
                  if (terminal) tasks.add(which.taskId)
                  else tasks.delete(which.taskId)
                  return { ...now, tasks }
                }),
            },
          }}
        />
        <p className="small">{T.plan.changeAgentHint}</p>
        {checking && (
          <p className="note" role="status">
            {T.plan.checking}
          </p>
        )}
        {refused !== null && (
          <p className="note bad">
            {T.plan.refused} <code>{refused}</code>
          </p>
        )}
        {inspection !== null && inspection.warnings.length > 0 && (
          <fieldset className="warnings" aria-describedby={`${id}-wh`}>
            <legend>{T.plan.warningsTitle}</legend>
            <p className="small" id={`${id}-wh`}>
              {T.plan.warningsHint}
            </p>
            {kinds.map((kind, i) => (
              <div key={kind} className="warning" data-warning={kind}>
                <p id={`${id}-w-${kind}`}>{T.warning[kind]}</p>
                {T.warningDetail[kind] &&
                  inspection.warnings
                    .filter((w) => w.kind === kind)
                    .map((w, j) => (
                      <p key={j} className="small">
                        {T.warningDetailLabel}
                        <code>{w.detail}</code>
                      </p>
                    ))}
                <div className="check">
                  <input
                    type="checkbox"
                    id={`${id}-c-${kind}`}
                    aria-describedby={`${id}-w-${kind}`}
                    ref={i === 0 ? firstWarning : undefined}
                    checked={seen.has(kind)}
                    onChange={(e) => {
                      const next = new Set(seen)
                      if (e.target.checked) next.add(kind)
                      else next.delete(kind)
                      setSeen(next)
                      setWarningsError(false)
                    }}
                  />
                  <label htmlFor={`${id}-c-${kind}`}>{T.plan.acknowledge}</label>
                </div>
              </div>
            ))}
            {warningsError && (
              <p className="err" role="alert">
                {T.plan.warningsMissing}
              </p>
            )}
          </fieldset>
        )}
        <Notices lines={planNotices(working, providers, inTerminal)} id={`${id}-n`} />
        {changing && (
          <div className="stack">
            <label htmlFor={`${id}-note`}>{T.plan.changeNote}</label>
            <textarea
              id={`${id}-note`}
              ref={noteRef}
              className="field"
              rows={2}
              value={note}
              aria-invalid={error}
              aria-describedby={error ? `${id}-err` : undefined}
              onChange={(e) => {
                setNote(e.target.value)
                setError(false)
              }}
            />
            {error && (
              <p className="err" id={`${id}-err`} role="alert">
                {T.plan.noteRequired}
              </p>
            )}
          </div>
        )}
      </div>
      <footer>
        {!changing ? (
          <>
            <button
              className="btn primary"
              disabled={busy || checking || refused !== null}
              onClick={() => void decide(true)}
            >
              {T.plan.approve}
            </button>
            <button
              className="btn"
              onClick={() => {
                setChanging(true)
                requestAnimationFrame(() => noteRef.current?.focus())
              }}
            >
              {T.plan.change}
            </button>
          </>
        ) : (
          <>
            <button className="btn primary" disabled={busy} onClick={() => void decide(false)}>
              {T.plan.sendChange}
            </button>
            <button className="btn" onClick={() => setChanging(false)}>
              {T.plan.cancel}
            </button>
          </>
        )}
      </footer>
    </section>
  )
}

const BRANCH = /^(?!-)(?!.*\.\.)[A-Za-z0-9._/-]{1,100}$/

/** After the results: the merged result, its review, reworks and saving to a new branch (M6). */
function Finish() {
  const { team } = useApp()
  if (team === null) return null
  const t = team.team
  const tasks = t.approved?.plan.tasks ?? []
  const allDone = tasks.length > 0 && tasks.every((task) => Object.hasOwn(t.results, task.taskId))
  if (t.git === null) return allDone ? <p className="small">{T.panel.noRepo}</p> : null
  if (!allDone && t.git.merge.entries.length === 0 && t.git.save === null) return null
  return <FinishCard team={t} />
}

function FinishCard({ team }: { readonly team: Team }) {
  const { act, openPanel } = useApp()
  const [branch, setBranch] = useState("")
  const [seenNew, setSeenNew] = useState(false)
  const [error, setError] = useState<"branch" | "new" | null>(null)
  const [busy, setBusy] = useState(false)
  const id = useId()
  const git = team.git!
  const save = git.save
  const announce = useAnnounce()
  // The save request this card sent (the server numbers them), until its outcome is known.
  const asked = useRef<number | null>(null)
  const savedLine = useRef<HTMLDivElement>(null)
  const branchField = useRef<HTMLInputElement>(null)
  // When the user's own save ends, say how and put focus where the next step is: on the
  // saved line, or back in the branch field to try again. The save button is gone by then.
  useEffect(() => {
    if (asked.current === null || save === null || save.request <= asked.current) return
    if (save.status === "requested") return
    asked.current = null
    if (save.status === "saved") {
      announce(T.save.done(save.branch))
      savedLine.current?.focus()
    } else {
      announce(save.status === "failed" ? `${T.save.failed}${save.detail ?? ""}` : `${T.save.uncertain}${save.branch}`)
      branchField.current?.focus()
    }
  }, [save, announce])
  if (save?.status === "saved") {
    return (
      <div className="record" data-saved={save.branch} ref={savedLine} tabIndex={-1}>
        <span aria-hidden="true">✓</span>
        <span>
          {T.save.done(save.branch)} <span className="tag">{T.stream.unverified}</span>
          {save.moved && <span className="block small">{T.save.moved}</span>}
        </span>
      </div>
    )
  }
  const state = finishState(team)
  const stop = blocked(team)
  const newFiles = git.merge.newFiles
  const submit = async () => {
    if (!BRANCH.test(branch.trim())) return setError("branch")
    if (newFiles.length > 0 && !seenNew) return setError("new")
    setBusy(true)
    asked.current = save?.request ?? 0
    const outcome = await act({ _tag: "SaveResult", branch: branch.trim(), newFiles })
    // A refused request has no outcome to wait for; the refusal was already announced.
    if (!outcome.ok) asked.current = null
    setBusy(false)
  }
  return (
    <section className="card" aria-labelledby={`${id}-t`} data-finish={state}>
      <header>
        <h2 id={`${id}-t`}>
          {T.save.title} <span className="tag">{T.stream.unverified}</span>
        </h2>
      </header>
      <div className="body">
        {state !== "ready" && <p className="note">{T.save[state]}</p>}
        {git.review?.status === "stale" && state !== "stale" && <p className="note">{T.save.stale}</p>}
        <p className="small">{T.save.note}</p>
        {git.merge.commit !== null && (
          <button className="btn sm self-start" onClick={(e) => openPanel({ kind: "merged" }, e.currentTarget)}>
            {T.panel.merged}
          </button>
        )}
        {state === "ready" && !git.merge.newFilesComplete && <p className="note">{T.save.tooManyNew}</p>}
        {state === "ready" && newFiles.length > 0 && (
          <fieldset className="warnings">
            <legend>{T.save.newFiles}</legend>
            <ul className="files">
              {newFiles.map((f) => (
                <li key={f}>
                  <code>{f}</code>
                </li>
              ))}
            </ul>
            <div className="check">
              <input
                type="checkbox"
                id={`${id}-n`}
                checked={seenNew}
                aria-invalid={error === "new"}
                onChange={(e) => {
                  setSeenNew(e.target.checked)
                  setError(null)
                }}
              />
              <label htmlFor={`${id}-n`}>{T.save.newFilesConfirm}</label>
            </div>
            {error === "new" && (
              <p className="err" role="alert">
                {T.save.newFilesRequired}
              </p>
            )}
          </fieldset>
        )}
        {save?.status === "requested" && (
          <p className="note" role="status">
            {T.save.saving(save.branch)}
          </p>
        )}
        {save?.status === "failed" && (
          <p className="note bad">
            {T.save.failed} <code>{save.detail}</code>
          </p>
        )}
        {save?.status === "uncertain" && (
          <p className="note bad">
            {T.save.uncertain} <code>{save.branch}</code>
            {save.detail !== null && (
              <span className="block">
                <code>{save.detail}</code>
              </span>
            )}
          </p>
        )}
        <label htmlFor={`${id}-b`}>{T.save.branch}</label>
        <input
          id={`${id}-b`}
          ref={branchField}
          className="field"
          value={branch}
          placeholder="c3code/…"
          aria-invalid={error === "branch"}
          aria-describedby={error === "branch" ? `${id}-be` : undefined}
          onChange={(e) => {
            setBranch(e.target.value)
            setError(null)
          }}
        />
        {error === "branch" && (
          <p className="err" id={`${id}-be`} role="alert">
            {T.save.branchInvalid}
          </p>
        )}
        {stop && <p className="warnText">{T.stream.stopUnknown}</p>}
      </div>
      <footer>
        <button
          className="btn primary"
          disabled={
            busy ||
            stop ||
            state !== "ready" ||
            !git.merge.newFilesComplete ||
            branch.trim() === "" ||
            save?.status === "requested"
          }
          onClick={() => void submit()}
        >
          {T.save.action}
        </button>
      </footer>
      <Rework team={team} />
    </section>
  )
}

/** Why the result cannot be saved yet, or "ready". The server checks again when asked. */
const finishState = (
  team: Team,
): "ready" | "conflict" | "blocked" | "waitingTasks" | "merging" | "reviewing" | "stale" | "voided" => {
  const git = team.git!
  if (git.blocked !== null) return "blocked"
  if (git.merge.conflict !== null) return "conflict"
  const tasks = team.approved?.plan.tasks ?? []
  const waiting = tasks.some((t) => {
    const task = git.tasks[t.taskId]
    const record = task?.record ?? null
    if (record === null) return false
    const u = record.unapproved
    return (
      (record.outside.length > 0 && !task!.outsideAccepted) ||
      (u !== null && u.files.length + u.tools.length > 0 && !task!.unapprovedConfirmed)
    )
  })
  if (waiting) return "waitingTasks"
  const merged =
    git.merge.commit !== null &&
    git.merge.entries.length === tasks.length &&
    // Every task at its latest commit. The merge keeps its own order, not the plan's.
    tasks.every((t) => {
      const task = git.tasks[t.taskId]
      const entry = git.merge.entries.find((e) => e.taskId === t.taskId)
      return entry !== undefined && entry.commit === (task?.resolution ?? task?.record?.commit)
    })
  if (!merged) return "merging"
  if (team.approved?.plan.reviewer == null) return "ready"
  if (git.review?.status === "voided") return "voided"
  if (git.review?.status === "stale" && git.review.commit !== git.merge.commit) return "stale"
  return git.review?.status === "current" && git.review.commit === git.merge.commit ? "ready" : "reviewing"
}

/** Send one delivered task back to its worker (M6, at most 2 per team). */
function Rework({ team }: { readonly team: Team }) {
  const { act } = useApp()
  const [open, setOpen] = useState(false)
  const [taskId, setTaskId] = useState("")
  const [note, setNote] = useState("")
  const [error, setError] = useState(false)
  const [busy, setBusy] = useState(false)
  const noteRef = useRef<HTMLTextAreaElement>(null)
  const id = useId()
  const left = 2 - (team.git?.reworks ?? 0)
  const tasks = (team.approved?.plan.tasks ?? []).filter((t) => Object.hasOwn(team.results, t.taskId))
  const chosen = taskId === "" ? (tasks[0]?.taskId ?? "") : taskId
  if (team.status !== "active" || tasks.length === 0) return null
  const send = async () => {
    if (note.trim() === "") {
      setError(true)
      noteRef.current?.focus()
      return
    }
    setBusy(true)
    const outcome = await act({ _tag: "ReworkTask", taskId: chosen, note: note.trim() })
    setBusy(false)
    if (outcome.ok) {
      setOpen(false)
      setNote("")
    }
  }
  return (
    <div className="body">
      {left <= 0 ? (
        <p className="small">{T.tray.reworksUsed}</p>
      ) : !open ? (
        <button className="btn sm self-start" aria-expanded={false} onClick={() => setOpen(true)}>
          {T.save.rework}
        </button>
      ) : (
        <div className="stack">
          <p className="small">{T.save.reworkLeft(left)}</p>
          <label htmlFor={`${id}-t`}>{T.save.reworkTask}</label>
          <select id={`${id}-t`} value={chosen} onChange={(e) => setTaskId(e.target.value)}>
            {tasks.map((t) => (
              <option key={t.taskId} value={t.taskId}>
                {taskTitle(team, t.taskId)}
              </option>
            ))}
          </select>
          <label htmlFor={`${id}-n`}>{T.save.reworkNote}</label>
          <textarea
            id={`${id}-n`}
            ref={noteRef}
            className="field"
            rows={2}
            value={note}
            aria-invalid={error}
            aria-describedby={error ? `${id}-e` : undefined}
            onChange={(e) => {
              setNote(e.target.value)
              setError(false)
            }}
          />
          {error && (
            <p className="err" id={`${id}-e`} role="alert">
              {T.save.reworkNoteRequired}
            </p>
          )}
          <div className="row-acts">
            <button className="btn primary" disabled={busy} onClick={() => void send()}>
              {T.save.reworkSend}
            </button>
            <button className="btn" onClick={() => setOpen(false)}>
              {T.plan.cancel}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
