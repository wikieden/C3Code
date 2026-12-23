/**
 * Items waiting for the user, one at a time, above the message box (ui-design 2, 5).
 *
 *   - A new item only changes the count and is announced; focus and typing are untouched.
 *   - After the user handles one, focus goes to the next item's heading, never to its
 *     approve button, so a second Enter cannot approve something unread.
 *   - Approving has no shortcut. Each approval is for this one action.
 */
import { REQUEST_TEXT_MAX, type Team } from "@c3code/contracts"
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react"
import { useAnnounce } from "../a11y/live.tsx"
import { useApp } from "../app/App.tsx"
import { agentName, blocked, isDirect, taskTitle, type PendingItem } from "../model/team.ts"
import { T, wordsOf } from "../text/zh.ts"
import { activityText } from "./TerminalState.tsx"

const describe = (team: Team, item: PendingItem): string => {
  switch (item.kind) {
    case "approval":
      return (item.approval.ask?._tag === "Guarded" ? T.tray.guardedTitle : T.tray.approvalTitle)(
        agentName(team, item.agent),
        T.approvalKind[item.approval.request.kind],
      )
    case "question":
      return T.tray.questionTitle(agentName(team, item.agent))
    case "in-terminal":
      return T.tray.inTerminalTitle(agentName(team, item.agent))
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
    case "unconfirmed":
      return wordsOf(team).tray.unconfirmedTitle(taskTitle(team, item.taskId))
    case "conflict":
      return (item.conflict.unresolvedIn === undefined ? T.tray.conflictTitle : T.tray.conflictLeftTitle)(
        taskTitle(team, item.conflict.taskId),
      )
    case "blocked":
      return T.tray.blockedTitle(T.operation[item.blocked.operation])
    case "effect":
      return T.tray.effectTitle(T.effectStep[item.effect.intent._tag])
    case "agent-stopped":
      if (item.why === "refused") return T.direct.refusedTitle
      if (item.why === "limit") return T.tray.agentLimitTitle(agentName(team, item.agent), item.agent.workLimit ?? 0)
      return (item.why === "user" ? T.tray.agentStoppedTitle : T.tray.agentExitedTitle)(agentName(team, item.agent))
    case "no-result":
      return T.tray.noResultTitle(agentName(team, item.agent))
  }
}

const Files = ({ files }: { readonly files: ReadonlyArray<string> }) => (
  <ul className="files">
    {files.map((f) => (
      <li key={f}>
        <code>{f}</code>
      </li>
    ))}
  </ul>
)

/** O6: a command on the list of those that always wait for the user. */
const isGuarded = (item: PendingItem) => item.kind === "approval" && item.approval.ask?._tag === "Guarded"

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
      <div className={isGuarded(first) ? "card attn guarded" : "card attn"} data-item={first.kind} data-id={first.id}>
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
  const { act, dismiss, focusComposer, openPanel } = useApp()
  const words = wordsOf(team)
  const direct = isDirect(team)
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
    case "no-result":
      // It goes when the worker submits or starts another turn.
      return (
        <>
          <div className="body">
            <p>{item.agent.runtime === "terminal" ? T.tray.noResultBody : T.tray.noResultChatBody}</p>
          </div>
          <footer>
            <button
              className="btn primary"
              onClick={(e) =>
                openPanel(
                  {
                    kind: "agent",
                    agentId: item.agent.id,
                    ...(item.agent.runtime === "terminal" ? { tab: "terminal" as const } : {}),
                  },
                  e.currentTarget,
                )
              }
            >
              {item.agent.runtime === "terminal" ? T.tray.openTerminal : T.tray.openAgent}
            </button>
          </footer>
        </>
      )
    case "in-terminal":
      // Nothing to mark as handled: it goes when the program reports that it went on.
      return (
        <>
          <div className="body">
            <p>{activityText(item.state)}</p>
            <p className="small">{T.tray.inTerminalBody}</p>
          </div>
          <footer>
            <button
              className="btn primary"
              onClick={(e) => openPanel({ kind: "agent", agentId: item.agent.id, tab: "terminal" }, e.currentTarget)}
            >
              {T.tray.openTerminal}
            </button>
          </footer>
        </>
      )
    case "unknown":
      return (
        <>
          <div className="body">
            <p>{T.tray.unknownBody}</p>
            {item.agent.detail !== "" && <p className="small">{T.processDetail(item.agent.detail)}</p>}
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
              {words.tray.resume}
            </button>
          </footer>
        </>
      )
    case "failed":
      return (
        <>
          <div className="body">
            <p>{words.tray.failedBody}</p>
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
            <p>{words.tray.unapprovedBody}</p>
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
            <p>{item.accept ? T.tray.outsideBody : T.tray.outsideNote}</p>
            <Files files={item.files} />
          </div>
          <footer>
            {item.accept ? (
              <button
                className="btn primary"
                disabled={busy}
                onClick={() => void run(() => act({ _tag: "AcceptOutOfScope", taskId: item.taskId }))}
              >
                {T.tray.acceptOutside}
              </button>
            ) : (
              <button
                className="btn primary"
                onClick={() => {
                  dismiss(item.id)
                  onDone()
                }}
              >
                {T.tray.acknowledge}
              </button>
            )}
          </footer>
          {item.accept && <ReworkHere team={team} taskId={item.taskId} onDone={onDone} />}
        </>
      )
    case "unconfirmed":
      return (
        <>
          <div className="body">
            <p>{words.tray.unconfirmedBody}</p>
            <Files files={item.unapproved.files} />
            {item.unapproved.tools.length > 0 && (
              <ul className="files">
                {item.unapproved.tools.map((u, i) => (
                  <li key={i}>
                    <code>{u.tool}</code> {u.detail !== null && <code>{u.detail}</code>}
                  </li>
                ))}
              </ul>
            )}
            {item.unapproved.commands.length > 0 && (
              <>
                <p className="small">{T.tray.unconfirmedCommands}</p>
                <Files files={item.unapproved.commands} />
              </>
            )}
          </div>
          <footer>
            <button
              className="btn primary"
              disabled={busy}
              onClick={() => void run(() => act({ _tag: "ConfirmUnapproved", taskId: item.taskId }))}
            >
              {T.tray.confirmUnapproved}
            </button>
            {direct && (
              <button className="btn" onClick={(e) => openPanel({ kind: "merged" }, e.currentTarget)}>
                {T.direct.open}
              </button>
            )}
          </footer>
          {!direct && <ReworkHere team={team} taskId={item.taskId} onDone={onDone} />}
        </>
      )
    case "conflict":
      return <Conflict item={item} team={team} onDone={onDone} />
    case "blocked":
      return (
        <>
          <div className="body">
            <p>{T.tray.blockedBody}</p>
            <p>
              <code className="block">{item.blocked.reason}</code>
            </p>
            {item.blocked.tasks.length > 0 && !direct && (
              <p className="small">
                {T.tray.blockedTasks}：{item.blocked.tasks.map((t) => taskTitle(team, t)).join("、")}
              </p>
            )}
          </div>
          <footer>
            <button
              className="btn primary"
              disabled={busy}
              onClick={() => void run(() => act({ _tag: "RetryGitStep", rerecord: false }))}
            >
              {T.tray.retry}
            </button>
            {item.blocked.tasks.length > 0 && !direct && (
              <button
                className="btn"
                disabled={busy}
                onClick={() => void run(() => act({ _tag: "RetryGitStep", rerecord: true }))}
              >
                {T.tray.retryRerecord}
              </button>
            )}
          </footer>
        </>
      )
    case "effect": {
      const settle = (choice: "redo" | "done" | "abandon") =>
        void run(() => act({ _tag: "SettleEffect", effectId: item.effect.id, choice }))
      return (
        <>
          <div className="body">
            <p>
              {item.effect.state === "failed"
                ? T.tray.effectFailedBody(item.effect.attempts)
                : T.tray.effectUncertainBody}
            </p>
            {item.effect.detail !== null && (
              <p className="small">
                {T.tray.effectError}：<code>{item.effect.detail}</code>
              </p>
            )}
            <p className="small">{words.tray.effectRedoNote}</p>
          </div>
          <footer>
            <button className="btn primary" disabled={busy} onClick={() => settle("redo")}>
              {T.tray.effectRedo}
            </button>
            <button className="btn" disabled={busy} onClick={() => settle("done")}>
              {T.tray.effectDone}
            </button>
            <button className="btn" disabled={busy} onClick={() => settle("abandon")}>
              {T.tray.effectAbandon}
            </button>
          </footer>
        </>
      )
    }
    case "agent-stopped": {
      const lead = item.agent.role === "lead"
      const body = {
        user: words.tray.agentStoppedBody,
        exited: words.tray.agentExitedBody,
        limit: lead ? T.tray.leadLimitBody : words.tray.agentLimitBody,
        refused: T.direct.refusedBody,
      }
      const refused = item.why === "refused" ? (team.git?.inspection?.refused ?? null) : null
      return (
        <>
          <div className="body">
            <p>
              {body[item.why]} {refused !== null && <code>{refused}</code>}
            </p>
            {item.why === "refused" && <p>{T.direct.refusedNext}</p>}
            {item.why === "exited" && item.agent.detail !== "" && (
              <p className="small">{T.processDetail(item.agent.detail)}</p>
            )}
            {blocked(team) && <p className="warnText">{T.tray.resumeBlocked}</p>}
          </div>
          <footer>
            <button
              className="btn primary"
              disabled={busy || blocked(team)}
              onClick={() => void run(() => act({ _tag: "ResumeTeam" }))}
            >
              {item.why === "refused" ? T.direct.recheck : T.tray.agentContinue}
            </button>
            {/* A lead that was stopped reads nothing until it goes on. */}
            {!direct && !(lead && item.why === "limit") && (
              <button className="btn" onClick={focusComposer}>
                {T.tray.agentAdjust}
              </button>
            )}
          </footer>
        </>
      )
    }
  }
}

/**
 * The other answer to "accept these changes?" (M8): send the task back to its worker with a
 * note. A rework counts against the team's 2; the server refuses it while the worker runs.
 */
function ReworkHere({
  team,
  taskId,
  onDone,
}: {
  readonly team: Team
  readonly taskId: string
  readonly onDone: () => void
}) {
  const { act } = useApp()
  const [open, setOpen] = useState(false)
  const [note, setNote] = useState("")
  const [error, setError] = useState(false)
  const [busy, setBusy] = useState(false)
  const noteRef = useRef<HTMLTextAreaElement>(null)
  const opener = useRef<HTMLButtonElement>(null)
  const id = useId()
  const left = 2 - (team.git?.reworks ?? 0)
  // Opening puts focus in the note; cancelling puts it back on the button that opened it.
  const moved = useRef(false)
  useEffect(() => {
    if (!moved.current) return
    if (open) noteRef.current?.focus()
    else opener.current?.focus()
  }, [open])
  const toggle = (next: boolean) => {
    moved.current = true
    setOpen(next)
  }
  if (left <= 0)
    return (
      <div className="body">
        <p className="small">{T.tray.reworksUsed}</p>
      </div>
    )
  const send = async () => {
    if (note.trim() === "") {
      setError(true)
      noteRef.current?.focus()
      return
    }
    setBusy(true)
    const outcome = await act({ _tag: "ReworkTask", taskId, note: note.trim() })
    setBusy(false)
    if (outcome.ok) onDone()
  }
  if (!open)
    return (
      <div className="body">
        <button ref={opener} className="btn sm self-start" aria-expanded={false} onClick={() => toggle(true)}>
          {T.tray.reworkHere}
        </button>
      </div>
    )
  return (
    <div className="body stack" data-rework={taskId}>
      <p className="small">{T.save.reworkLeft(left)}</p>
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
        <button className="btn" onClick={() => toggle(false)}>
          {T.plan.cancel}
        </button>
      </div>
    </div>
  )
}

/**
 * A merge conflict (M6): the lead's proposal, then how to carry it out. The agent way is a
 * rework (at most 2 per team); the user way opens a worktree to resolve it in, then "resolved".
 */
/**
 * O8: in a real run the user chose to resolve a conflict themself six seconds after it came, when
 * the lead had no proposal yet and nothing else could be chosen, and then pressed "resolved" nine
 * times on files nobody had changed. So the card says what it waits for, choosing this takes a
 * second step, and then it says what to do.
 */
function Conflict({
  item,
  team,
  onDone,
}: {
  readonly item: Extract<PendingItem, { kind: "conflict" }>
  readonly team: Team
  readonly onDone: () => void
}) {
  const { act, openPanel } = useApp()
  const [busy, setBusy] = useState(false)
  const { conflict } = item
  const lead = team.agents.lead
  const reworksLeft = (team.git?.reworks ?? 0) < 2
  const [confirming, setConfirming] = useState(false)
  const step = conflict.by === "user" ? "steps" : confirming ? "confirm" : "choose"
  const textRef = useRef<HTMLParagraphElement>(null)
  const chooseRef = useRef<HTMLButtonElement>(null)
  const before = useRef(step)
  useLayoutEffect(() => {
    if (before.current === step) return
    if (step === "choose") chooseRef.current?.focus()
    else {
      textRef.current?.focus({ preventScroll: true })
      textRef.current?.parentElement?.scrollIntoView({ block: "nearest" })
    }
    before.current = step
  }, [step])
  const run = async (command: Parameters<typeof act>[0], done: boolean) => {
    setBusy(true)
    const outcome = await act(command)
    setBusy(false)
    if (outcome.ok && done) onDone()
  }
  // "Resolved" was refused: the reason in view, also the second time.
  const markersRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (conflict.markers.length > 0) markersRef.current?.scrollIntoView({ block: "nearest" })
  }, [conflict.request, conflict.markers.length])
  const view = (
    <button className="btn" onClick={(e) => openPanel({ kind: "conflict" }, e.currentTarget)}>
      {T.tray.viewConflict}
    </button>
  )
  return (
    <>
      <div className="body">
        {conflict.markers.length > 0 && (
          <div ref={markersRef} className="note" role="alert" data-conflict="markers">
            <p>{T.tray.markersLeft(conflict.request)}</p>
            <Files files={conflict.markers} />
          </div>
        )}
        {conflict.request > 0 && conflict.markers.length === 0 && <p className="small">{T.tray.conflictChecking}</p>}
        {step === "steps" && (
          <div className="stack" data-conflict="steps">
            <p ref={textRef} tabIndex={-1}>
              <strong>{T.tray.conflictSteps}</strong>
            </p>
            {conflict.path === null ? (
              <p className="small">{T.tray.conflictPreparing}</p>
            ) : (
              <ol className="steps">
                <li>
                  {T.tray.conflictOpen}
                  {conflict.files.map((f) => (
                    <code key={f} className="block">{`${conflict.path}/${f}`}</code>
                  ))}
                </li>
                <li>{T.tray.conflictEdit}</li>
                <li>{T.tray.conflictReturn}</li>
              </ol>
            )}
          </div>
        )}
        {step !== "steps" && (
          <>
            <p>{conflict.unresolvedIn === undefined ? T.tray.conflictBody : T.tray.conflictLeftBody}</p>
            <p className="small">{T.panel.conflictFiles}</p>
            <Files files={conflict.files} />
          </>
        )}
        {conflict.by === null && conflict.proposal === null && reworksLeft && (
          <p className="note">{lead?.turn == null ? T.tray.conflictNoProposal : T.tray.conflictWaiting}</p>
        )}
        {conflict.by === null && conflict.proposal !== null && <p>{T.tray.conflictDecide}</p>}
        {conflict.proposal !== null && (
          <blockquote className="quote" data-source="agent">
            <span className="by">{T.stream.quote(lead === undefined ? "主 agent" : agentName(team, lead))}</span>
            <p>{conflict.proposal}</p>
          </blockquote>
        )}
        {conflict.by === null && conflict.proposal !== null && reworksLeft && (
          <p className="small">{T.tray.resolveByAgentNote}</p>
        )}
        {conflict.by === null && !reworksLeft && <p className="note">{T.tray.conflictNoRework}</p>}
        {step === "confirm" && (
          <div className="stack">
            <p ref={textRef} tabIndex={-1}>
              <strong>{T.tray.resolveByUserConfirm}</strong>
            </p>
          </div>
        )}
      </div>
      <footer>
        {step !== "confirm" && view}
        {step === "confirm" && (
          <>
            <button key="cancel" className="btn" onClick={() => setConfirming(false)}>
              {T.plan.cancel}
            </button>
            <button
              key="confirm"
              className="btn apart"
              disabled={busy}
              onClick={() => void run({ _tag: "ResolveConflict", by: "user" }, false)}
            >
              {T.tray.resolveByUserYes}
            </button>
          </>
        )}
        {step === "choose" && (
          <>
            <button
              className="btn primary"
              disabled={busy || conflict.proposal === null || !reworksLeft}
              onClick={() => void run({ _tag: "ResolveConflict", by: "agent" }, true)}
            >
              {T.tray.resolveByAgent}
            </button>
            <button key="by-user" ref={chooseRef} className="btn" disabled={busy} onClick={() => setConfirming(true)}>
              {T.tray.resolveByUser}
            </button>
          </>
        )}
        {conflict.by === "user" && (
          <button
            className="btn primary"
            disabled={busy || conflict.path === null}
            onClick={() => void run({ _tag: "MarkResolved" }, false)}
          >
            {T.tray.markResolved}
          </button>
        )}
      </footer>
    </>
  )
}

/**
 * O8: in the first real runs the user approved a guarded command 1.5 seconds after its card came,
 * right after approving an ordinary one: it looked the same, with the same button in the same
 * place. So a guarded card looks different, declining stands where approving does elsewhere, and
 * approving takes two clicks in two places, so that clicking on in one place never runs it.
 */
function Approval({
  item,
  team,
  onDone,
}: {
  readonly item: Extract<PendingItem, { kind: "approval" }>
  readonly team: Team
  readonly onDone: () => void
}) {
  const { act, openPanel } = useApp()
  const [step, setStep] = useState<"choose" | "deny" | "confirm">("choose")
  const [note, setNote] = useState("")
  const [busy, setBusy] = useState(false)
  const noteRef = useRef<HTMLTextAreaElement>(null)
  const confirmRef = useRef<HTMLParagraphElement>(null)
  const approveRef = useRef<HTMLButtonElement>(null)
  const id = useId()
  const { request, ask } = item.approval
  const guarded = isGuarded(item)
  // Before the next key or click: Enter held down must not reach the button of the next step.
  const before = useRef(step)
  useLayoutEffect(() => {
    if (before.current === step) return
    if (step === "deny") noteRef.current?.focus()
    else if (step === "confirm") {
      confirmRef.current?.focus({ preventScroll: true })
      // The question and the command in view, or the start of them when they are too long.
      confirmRef.current?.parentElement?.scrollIntoView({ block: "nearest" })
    } else if (before.current === "confirm") approveRef.current?.focus()
    before.current = step
  }, [step])
  const denyButton = (
    <button key="deny" className={guarded ? "btn primary" : "btn"} onClick={() => setStep("deny")}>
      {T.tray.deny}
    </button>
  )
  const cancelButton = (
    <button key="cancel" className="btn" onClick={() => setStep("choose")}>
      {T.plan.cancel}
    </button>
  )
  const denySendButton = (
    <button key="deny-send" className="btn danger" disabled={busy} onClick={() => void decide(false)}>
      {T.tray.denySend}
    </button>
  )
  const openTerminal = (from: HTMLElement) =>
    openPanel({ kind: "agent", agentId: item.agent.id, tab: "terminal" }, from)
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
        {ask?._tag === "Guarded" && (
          <p className="note" data-ask="guarded">
            {T.tray.guarded(ask.entry)}
          </p>
        )}
        <p className="small">{T.tray.from(agentName(team, item.agent))}</p>
        <dl className="facts">
          {request.tool !== null && (request.command === null || request.kind === "tool") && (
            <>
              <dt>{T.approvalKind.tool}</dt>
              <dd>
                <code>{request.tool}</code>
              </dd>
            </>
          )}
          {request.command !== null && (
            <>
              <dt>{request.kind === "tool" ? T.tray.input : T.tray.command}</dt>
              <dd>
                <code className="cmd">{request.command}</code>
                {request.command.length >= REQUEST_TEXT_MAX && (
                  <p className="warnText">{T.tray.cut(REQUEST_TEXT_MAX)}</p>
                )}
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
        {ask?._tag === "Question" && (
          <p data-ask={ask.open ? "open" : "held"}>{ask.open ? T.tray.askedInBoth : T.tray.askedHere}</p>
        )}
        <p className="small">{T.tray.once}</p>
        {step === "confirm" && (
          <div className="stack">
            <p ref={confirmRef} tabIndex={-1}>
              <strong>{T.tray.confirmGuarded}</strong>
            </p>
            {request.command !== null && <code className="cmd">{request.command}</code>}
          </div>
        )}
        {step === "deny" && (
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
            {ask === undefined && !item.agent.capabilities.denyNoteInReply && (
              <p className="small">{T.tray.denyNoteNext}</p>
            )}
          </div>
        )}
      </div>
      <footer>
        {step === "confirm" ? (
          <>
            {cancelButton}
            {/* At the other end, away from the button that led here. */}
            <button key="run" className="btn danger apart" disabled={busy} onClick={() => void decide(true)}>
              {T.tray.runGuarded}
            </button>
          </>
        ) : step === "deny" ? (
          // Cancelling stands where the button that led here was.
          guarded ? (
            <>
              {cancelButton}
              {denySendButton}
            </>
          ) : (
            <>
              {denySendButton}
              {cancelButton}
            </>
          )
        ) : guarded ? (
          <>
            {denyButton}
            <button key="approve" ref={approveRef} className="btn" onClick={() => setStep("confirm")}>
              {T.tray.approveGuarded}
            </button>
          </>
        ) : (
          <>
            <button key="approve-once" className="btn primary" disabled={busy} onClick={() => void decide(true)}>
              {T.tray.approve}
            </button>
            {denyButton}
            {ask?._tag === "Question" && ask.open && (
              <button className="btn" onClick={(e) => openTerminal(e.currentTarget)}>
                {T.tray.openTerminal}
              </button>
            )}
            {ask?._tag === "Question" && !ask.open && (
              <button
                className="btn"
                disabled={busy}
                onClick={async (e) => {
                  const from = e.currentTarget
                  setBusy(true)
                  const outcome = await act({ _tag: "AnswerInTerminal", approvalId: item.approval.id })
                  setBusy(false)
                  if (outcome.ok) openTerminal(from)
                }}
              >
                {T.tray.answerInTerminal}
              </button>
            )}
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
