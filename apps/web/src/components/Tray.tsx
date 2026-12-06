/**
 * Items waiting for the user, one at a time, above the message box (ui-design 2, 5).
 *
 *   - A new item only changes the count and is announced; focus and typing are untouched.
 *   - After the user handles one, focus goes to the next item's heading, never to its
 *     approve button, so a second Enter cannot approve something unread.
 *   - Approving has no shortcut. Each approval is for this one action.
 */
import type { Team } from "@c3code/contracts"
import { useEffect, useId, useRef, useState } from "react"
import { useAnnounce } from "../a11y/live.tsx"
import { useApp } from "../app/App.tsx"
import { agentName, blocked, taskTitle, type PendingItem } from "../model/team.ts"
import { T } from "../text/zh.ts"

const describe = (team: Team, item: PendingItem): string => {
  switch (item.kind) {
    case "approval":
      return T.tray.approvalTitle(agentName(team, item.agent), T.approvalKind[item.approval.request.kind])
    case "question":
      return T.tray.questionTitle(agentName(team, item.agent))
    case "unknown":
      return T.tray.unknownTitle(agentName(team, item.agent))
    case "interrupted":
      return T.tray.interruptedTitle
    case "failed":
      return T.tray.failedTitle(agentName(team, item.agent))
    case "unapproved":
      return T.tray.unapprovedTitle(agentName(team, item.agent))
    case "outside":
      return T.tray.outsideTitle(taskTitle(team, item.taskId))
    case "conflict":
      return T.tray.conflictTitle(item.path)
  }
}

export function Tray({ items }: { readonly items: ReadonlyArray<PendingItem> }) {
  const { team, focusComposer } = useApp()
  const announce = useAnnounce()
  const seen = useRef<{ teamId: string | null; ids: Set<string> } | null>(null)
  // The id of the item the user just handled; cleared once it has left the list. The answer
  // and the snapshot without the item can arrive in either order, so both re-run the check.
  const handled = useRef<string | null>(null)
  const [tick, setTick] = useState(0)
  const heading = useRef<HTMLHeadingElement>(null)
  const teamId = team?.id ?? null
  const first = items[0]

  // Announce what is new. Never move focus for it.
  useEffect(() => {
    const ids = new Set(items.map((i) => i.id))
    const before = seen.current
    if (before === null || before.teamId !== teamId) {
      seen.current = { teamId, ids }
      return
    }
    const fresh = items.filter((i) => !before.ids.has(i.id))
    if (fresh.length > 0 && team !== null) announce(T.live.newItem(describe(team.team, fresh[0]!), items.length))
    seen.current = { teamId, ids }
  }, [items, teamId, team, announce])

  // After the user handled an item: the next one's heading, or back to the message box.
  useEffect(() => {
    if (handled.current === null || first?.id === handled.current) return
    handled.current = null
    if (first !== undefined) heading.current?.focus()
    else focusComposer()
  }, [tick, first?.id, focusComposer])

  if (team === null || first === undefined) return null
  const handledId = first.id
  const done = () => {
    handled.current = handledId
    setTick((t) => t + 1)
    announce(T.live.handled(items.length - 1))
  }
  return (
    <section id="tray" aria-label={T.tray.region}>
      <div className="card attn" data-item={first.kind}>
        <header>
          <div className="grow">
            <p className="small">
              {T.tray.region} · {T.tray.count(1, items.length)}
            </p>
            <h2 ref={heading} tabIndex={-1} id="tray-heading">
              {describe(team.team, first)}
            </h2>
          </div>
        </header>
        <Body key={first.id} item={first} team={team.team} onDone={done} />
      </div>
    </section>
  )
}

function Body({
  item,
  team,
  onDone,
}: {
  readonly item: PendingItem
  readonly team: Team
  readonly onDone: () => void
}) {
  const { act, git, openPanel, dismiss } = useApp()
  const [busy, setBusy] = useState(false)
  const run = async (f: () => Promise<{ ok: boolean }>) => {
    setBusy(true)
    const outcome = await f()
    setBusy(false)
    if (outcome.ok) onDone()
  }
  switch (item.kind) {
    case "approval":
      return <Approval item={item} team={team} onDone={onDone} />
    case "question":
      return <Question item={item} team={team} onDone={onDone} />
    case "unknown":
      return (
        <>
          <div className="body">
            <p>{T.tray.unknownBody}</p>
            {item.agent.detail !== "" && <p className="small">{item.agent.detail}</p>}
          </div>
          <footer>
            <button
              className="btn primary"
              disabled={busy}
              onClick={() => void run(() => act({ _tag: "RecheckAgent", agentId: item.agent.id }))}
            >
              {T.tray.recheck}
            </button>
          </footer>
        </>
      )
    case "interrupted":
      return (
        <>
          <div className="body">
            <p>{T.tray.interruptedBody}</p>
            {blocked(team) && <p className="warnText">{T.tray.resumeBlocked}</p>}
          </div>
          <footer>
            <button
              className="btn primary"
              disabled={busy || blocked(team)}
              onClick={() => void run(() => act({ _tag: "ResumeTeam" }))}
            >
              {T.tray.resume}
            </button>
          </footer>
        </>
      )
    case "failed":
      return (
        <>
          <div className="body">
            <p>{T.tray.failedBody}</p>
          </div>
          <footer>
            <button
              className="btn primary"
              disabled={busy}
              onClick={() => void run(() => act({ _tag: "ContinueAgent", agentId: item.agent.id }))}
            >
              {T.tray.continueAgent}
            </button>
          </footer>
        </>
      )
    case "unapproved":
      return (
        <>
          <div className="body">
            <p>{T.tray.unapprovedBody}</p>
            <ul className="files">
              {team.unapproved
                .filter((u) => u.agentId === item.agent.id)
                .map((u, i) => (
                  <li key={i}>
                    <code>{u.tool}</code> {u.detail !== null && <code>{u.detail}</code>}
                  </li>
                ))}
            </ul>
          </div>
          <footer>
            <button
              className="btn primary"
              onClick={() => {
                dismiss(item.id)
                onDone()
              }}
            >
              {T.tray.acknowledge}
            </button>
          </footer>
        </>
      )
    case "outside":
      return (
        <>
          <div className="body">
            <p>{T.tray.outsideBody}</p>
            <ul className="files">
              {item.files.map((f) => (
                <li key={f}>
                  <code>{f}</code>
                </li>
              ))}
            </ul>
          </div>
          <footer>
            <button
              className="btn primary"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  const outcome = await git({ _tag: "AcceptOutside", taskId: item.taskId })
                  if (outcome.ok) dismiss(item.id)
                  return outcome
                })
              }
            >
              {T.tray.acceptOutside}
            </button>
          </footer>
        </>
      )
    case "conflict":
      return (
        <>
          <div className="body">
            <p>{T.tray.conflictBody}</p>
          </div>
          <footer>
            <button className="btn" onClick={(e) => openPanel({ kind: "conflict" }, e.currentTarget)}>
              {T.tray.viewConflict}
            </button>
            <button
              className="btn primary"
              disabled={busy}
              onClick={() => void run(() => git({ _tag: "ConfirmConflictProposal" }))}
            >
              {T.tray.confirmProposal}
            </button>
          </footer>
        </>
      )
  }
}

function Approval({
  item,
  team,
  onDone,
}: {
  readonly item: Extract<PendingItem, { kind: "approval" }>
  readonly team: Team
  readonly onDone: () => void
}) {
  const { act } = useApp()
  const [denying, setDenying] = useState(false)
  const [note, setNote] = useState("")
  const [busy, setBusy] = useState(false)
  const noteRef = useRef<HTMLTextAreaElement>(null)
  const id = useId()
  const { request } = item.approval
  const decide = async (approve: boolean) => {
    setBusy(true)
    const outcome = await act({
      _tag: "DecideApproval",
      approvalId: item.approval.id,
      approve,
      note: approve || note.trim() === "" ? null : note.trim(),
    })
    setBusy(false)
    if (outcome.ok) onDone()
  }
  return (
    <>
      <div className="body">
        <p className="small">{T.tray.from(agentName(team, item.agent))}</p>
        <dl className="facts">
          {request.command !== null && (
            <>
              <dt>{T.tray.command}</dt>
              <dd>
                <code className="cmd">{request.command}</code>
              </dd>
            </>
          )}
          {request.tool !== null && request.command === null && (
            <>
              <dt>{T.approvalKind.tool}</dt>
              <dd>
                <code>{request.tool}</code>
              </dd>
            </>
          )}
          {request.cwd !== null && (
            <>
              <dt>{T.tray.cwd}</dt>
              <dd>
                <code>{request.cwd}</code>
              </dd>
            </>
          )}
          {request.reason !== null && (
            <>
              <dt>{T.tray.reason}</dt>
              <dd>
                <span className="by">{T.stream.quote(agentName(team, item.agent))}：</span>
                {request.reason}
              </dd>
            </>
          )}
          {request.files !== null && request.files.length > 0 && (
            <>
              <dt>{T.tray.files}</dt>
              <dd>
                {request.files.map((f) => (
                  <code key={f} className="block">
                    {f}
                  </code>
                ))}
              </dd>
            </>
          )}
        </dl>
        <p className="small">{T.tray.once}</p>
        {denying && (
          <div className="stack">
            <label htmlFor={`${id}-note`}>{T.tray.denyNote}</label>
            <textarea
              id={`${id}-note`}
              ref={noteRef}
              className="field"
              rows={2}
              value={note}
              placeholder={T.tray.denyNoteHint}
              onChange={(e) => setNote(e.target.value)}
            />
            {!item.agent.capabilities.denyNoteInReply && <p className="small">{T.tray.denyNoteNext}</p>}
          </div>
        )}
      </div>
      <footer>
        {!denying ? (
          <>
            <button className="btn primary" disabled={busy} onClick={() => void decide(true)}>
              {T.tray.approve}
            </button>
            <button
              className="btn"
              onClick={() => {
                setDenying(true)
                requestAnimationFrame(() => noteRef.current?.focus())
              }}
            >
              {T.tray.deny}
            </button>
          </>
        ) : (
          <>
            <button className="btn danger" disabled={busy} onClick={() => void decide(false)}>
              {T.tray.denySend}
            </button>
            <button className="btn" onClick={() => setDenying(false)}>
              {T.plan.cancel}
            </button>
          </>
        )}
      </footer>
    </>
  )
}

function Question({
  item,
  team,
  onDone,
}: {
  readonly item: Extract<PendingItem, { kind: "question" }>
  readonly team: Team
  readonly onDone: () => void
}) {
  const { act } = useApp()
  const [answer, setAnswer] = useState("")
  const [error, setError] = useState(false)
  const [busy, setBusy] = useState(false)
  const ref = useRef<HTMLTextAreaElement>(null)
  const id = useId()
  const lead = team.agents.lead
  const send = async () => {
    if (answer.trim() === "") {
      setError(true)
      ref.current?.focus()
      return
    }
    setBusy(true)
    const outcome = await act({ _tag: "AnswerUserQuestion", questionId: item.question.id, text: answer.trim() })
    setBusy(false)
    if (outcome.ok) onDone()
  }
  return (
    <>
      <div className="body">
        <p className="small">{T.tray.questionVia}</p>
        <blockquote className="quote" data-source="agent">
          <span className="by">{T.stream.quote(lead === undefined ? "主 agent" : agentName(team, lead))}</span>
          <p>{item.question.escalation ?? item.question.text}</p>
        </blockquote>
        <label htmlFor={`${id}-a`}>{T.tray.answer}</label>
        <textarea
          id={`${id}-a`}
          ref={ref}
          className="field"
          rows={2}
          value={answer}
          aria-invalid={error}
          aria-describedby={error ? `${id}-err` : undefined}
          onChange={(e) => {
            setAnswer(e.target.value)
            setError(false)
          }}
        />
        {error && (
          <p className="err" id={`${id}-err`} role="alert">
            {T.tray.answerRequired}
          </p>
        )}
      </div>
      <footer>
        <button className="btn primary" disabled={busy} onClick={() => void send()}>
          {T.tray.answerSend}
        </button>
      </footer>
    </>
  )
}
