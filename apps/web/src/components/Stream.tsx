/**
 * The conversation: the goal, the plans, the user's messages, results, the review, and a
 * one-line record of each decision. Agent words are quoted with who said them; C3Code's own
 * words never call a result verified (M7 plan 2.6).
 */
import type { Plan, Team } from "@c3code/contracts"
import { useEffect, useId, useRef, useState } from "react"
import { useApp } from "../app/App.tsx"
import { agentName, blocked, planNotices, streamItems, taskTitle, type StreamItem } from "../model/team.ts"
import { NO_PROCESS_NOTE, PROVIDER_NAME, T } from "../text/zh.ts"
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
    case "user":
      return (
        <div className="user" aria-label={T.stream.you}>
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

export function PlanTable({ plan }: { readonly plan: Plan }) {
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
            <dd>{PROVIDER_NAME[task.provider]}</dd>
          </dl>
        </div>
      ))}
      <div className="task">
        <dl className="facts">
          <dt>{T.plan.reviewer}</dt>
          <dd>{plan.reviewer === null ? T.plan.noReviewer : PROVIDER_NAME[plan.reviewer]}</dd>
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
  const noteRef = useRef<HTMLTextAreaElement>(null)
  const id = useId()
  const dirty = team?.git?.project.uncommitted ?? 0
  const decide = async (approve: boolean) => {
    if (!approve && note.trim() === "") {
      setError(true)
      noteRef.current?.focus()
      return
    }
    setBusy(true)
    await act({ _tag: "DecidePlan", version, approve, note: approve ? null : note.trim() })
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
        <PlanTable plan={plan} />
        {dirty > 0 && <p className="note">{T.plan.dirty(dirty)}</p>}
        <Notices lines={planNotices(plan, providers)} id={`${id}-n`} />
        <p className="small">{T.plan.changeAgentLater}</p>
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
            <button className="btn primary" disabled={busy} onClick={() => void decide(true)}>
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

/** After the results: the merged changes and saving to a new branch (M6 data). */
function Finish() {
  const { team, git, openPanel } = useApp()
  const [branch, setBranch] = useState("")
  const id = useId()
  if (team === null) return null
  const view = team.git
  const tasks = team.team.approved?.plan.tasks ?? []
  const allDone = tasks.length > 0 && tasks.every((t) => Object.hasOwn(team.team.results, t.taskId))
  if (!allDone) return null
  if (view === null) return <p className="small">{T.panel.gitLater}</p>
  if (view.saved !== null) {
    return (
      <p className="record" data-saved={view.saved.branch}>
        <span aria-hidden="true">✓</span>
        {T.save.done(view.saved.branch)} {T.stream.unverified}
      </p>
    )
  }
  if (view.merged === null) return null
  const stop = blocked(team.team)
  return (
    <section className="card" aria-labelledby={`${id}-t`}>
      <header>
        <h2 id={`${id}-t`}>
          {T.save.title} <span className="tag">{T.stream.unverified}</span>
        </h2>
      </header>
      <div className="body">
        {view.reviewStale && <p className="note">{T.save.stale}</p>}
        <p className="small">{T.save.note}</p>
        <button className="btn sm self-start" onClick={(e) => openPanel({ kind: "merged" }, e.currentTarget)}>
          {T.panel.merged}
        </button>
        <label htmlFor={`${id}-b`}>{T.save.branch}</label>
        <input
          id={`${id}-b`}
          className="field"
          value={branch}
          placeholder="c3code/…"
          onChange={(e) => setBranch(e.target.value)}
        />
        {stop && <p className="warnText">{T.stream.stopUnknown}</p>}
      </div>
      <footer>
        <button
          className="btn primary"
          disabled={stop || branch.trim() === ""}
          onClick={() => void git({ _tag: "SaveBranch", branch: branch.trim() })}
        >
          {T.save.action}
        </button>
      </footer>
    </section>
  )
}
