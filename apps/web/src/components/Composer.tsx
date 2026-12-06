/**
 * The message box and the queue above it (ui-design 2, 4.1, 5).
 *
 *   - Enter sends, Shift+Enter is a new line; Enter that confirms an input method's choice
 *     never sends (a11y/enter.ts).
 *   - While the team works, messages to the lead queue for its next turn. "Send now" is
 *     offered only to an agent that can take a message mid-turn; in v0.1 none can.
 *   - With an empty box while the team works, the send button stops the team, after a
 *     confirmation. Nothing here stops anything without one.
 */
import { useId, useRef, useState, type Ref } from "react"
import { EnterGuard } from "../a11y/enter.ts"
import { useAnnounce } from "../a11y/live.tsx"
import { useApp } from "../app/App.tsx"
import { newTeamId } from "../data/store.ts"
import { canSendNow, choices, leadNotices, leadOf, queuedForLead } from "../model/team.ts"
import { PROVIDER_NAME, T } from "../text/zh.ts"
import { ConfirmStop } from "./Dialog.tsx"
import { Notices } from "./Notices.tsx"

const MAX_HEIGHT = 180

const grow = (t: HTMLTextAreaElement) => {
  t.style.height = "auto"
  t.style.height = `${Math.min(t.scrollHeight, MAX_HEIGHT)}px`
}

export function Composer({ ref }: { readonly ref?: Ref<HTMLTextAreaElement> }) {
  const { team, providers, act, create } = useApp()
  const announce = useAnnounce()
  const [text, setText] = useState("")
  const [hint, setHint] = useState<string | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const leadChoices = choices(providers, "lead").filter((c) => c.allowed)
  const [leadPick, setLeadPick] = useState<string | null>(null)
  const guard = useRef(new EnterGuard())
  const box = useRef<HTMLTextAreaElement | null>(null)
  const id = useId()

  const lead = team === null ? undefined : leadOf(team.team)
  const chosenLead = leadPick ?? leadChoices[0]?.entry.provider ?? null
  const active = team?.team.status === "active"
  const working =
    team !== null &&
    active &&
    Object.values(team.team.agents).some(
      (a) => a.turn !== null || a.process === "requested" || a.process === "starting",
    )

  const send = async (now: boolean) => {
    const value = text.trim()
    if (value === "" || busy) return
    if (team === null) {
      if (chosenLead === null) return
      setBusy(true)
      const outcome = await create(newTeamId(), { _tag: "CreateTeam", goal: value, lead: chosenLead as never })
      setBusy(false)
      if (outcome.ok) setText("")
      return
    }
    if (now && lead !== undefined && !canSendNow(lead.capabilities)) {
      // Not offered, so not done: the message stays in the box (ui-design 4.1).
      setHint(T.sendNowUnavailable)
      announce(T.sendNowUnavailable)
      return
    }
    if (!active) return
    setBusy(true)
    const outcome = await act({ _tag: "SendToLead", text: value })
    setBusy(false)
    if (outcome.ok) {
      setText("")
      setHint(null)
      announce(working ? T.live.queued : T.live.sent)
      if (box.current !== null) requestAnimationFrame(() => box.current !== null && grow(box.current))
    }
  }

  const showStop = team !== null && working && text.trim() === ""
  const queued = team === null ? [] : queuedForLead(team.team)

  return (
    <>
      {queued.length > 0 && team !== null && <Queue />}
      <div className="composer">
        <label className="sr" htmlFor={`${id}-box`}>
          {team === null ? T.composerPlaceholderNew : T.composerLabel}
        </label>
        <textarea
          id={`${id}-box`}
          ref={(node) => {
            box.current = node
            if (typeof ref === "function") ref(node)
            else if (ref != null) (ref as { current: HTMLTextAreaElement | null }).current = node
          }}
          rows={1}
          value={text}
          disabled={team !== null && !active}
          placeholder={team === null ? T.composerPlaceholderNew : T.composerPlaceholder}
          aria-describedby={hint === null ? undefined : `${id}-hint`}
          onChange={(e) => {
            setText(e.target.value)
            grow(e.target)
          }}
          onCompositionStart={() => guard.current.compositionStart()}
          onCompositionEnd={(e) => guard.current.compositionEnd(e.timeStamp)}
          onKeyDown={(e) => {
            const action = guard.current.decide({
              key: e.key,
              shiftKey: e.shiftKey,
              metaKey: e.metaKey,
              ctrlKey: e.ctrlKey,
              altKey: e.altKey,
              isComposing: e.nativeEvent.isComposing,
              keyCode: e.nativeEvent.keyCode,
              timeStamp: e.timeStamp,
            })
            if (action === "send" || action === "send-now") {
              e.preventDefault()
              void send(action === "send-now")
            }
          }}
        />
        <div className="tools">
          {team === null ? (
            <label className="small">
              {T.leadLabel}{" "}
              <select value={chosenLead ?? ""} onChange={(e) => setLeadPick(e.target.value)}>
                {leadChoices.map((c) => (
                  <option key={c.entry.provider} value={c.entry.provider}>
                    {PROVIDER_NAME[c.entry.provider]}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            lead !== undefined && (
              <span className="small" title={T.leadFixed}>
                {T.leadLabel}：{PROVIDER_NAME[lead.provider]}
              </span>
            )
          )}
          <span className="small">
            {T.permission}：{T.permissionAsk}
          </span>
          <span className="grow" />
          {showStop ? (
            <button className="btn icon send danger" aria-label={T.stopTeam} onClick={() => setConfirming(true)}>
              ■
            </button>
          ) : (
            <button
              className="btn icon send primary"
              aria-label={working ? T.queueSend : T.send}
              disabled={text.trim() === "" || busy || (team !== null && !active)}
              onClick={() => void send(false)}
            >
              ↑
            </button>
          )}
        </div>
      </div>
      {hint !== null && (
        <p className="small hintline" id={`${id}-hint`}>
          {hint}
        </p>
      )}
      {team === null && (
        <Notices lines={leadNotices(providers.find((p) => p.provider === chosenLead))} id={`${id}-n`} />
      )}
      <ConfirmStop
        open={confirming}
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false)
          void act({ _tag: "StopTeam" })
        }}
      />
    </>
  )
}

function Queue() {
  const { team, act } = useApp()
  if (team === null) return null
  const queued = queuedForLead(team.team)
  const lead = leadOf(team.team)
  const canResend = team.team.status === "active" && lead?.process === "running"
  return (
    <section className="queue" aria-label={T.queue.region}>
      {queued.map((m) => {
        const text = (m.body as { text?: unknown } | null)?.text
        return (
          <div className="qmsg" key={m.id} data-delivery={m.delivery}>
            <span className="small">
              {m.delivery === "queued" || m.delivery === "sending"
                ? T.queue.queued
                : m.delivery === "unknown"
                  ? T.queue.unknown
                  : T.queue.unsent}
            </span>
            <span className="grow clip">{typeof text === "string" ? text : ""}</span>
            {(m.delivery === "unsent" || m.delivery === "unknown") && (
              <button
                className="btn sm"
                disabled={!canResend}
                onClick={() => void act({ _tag: "ResendMessage", messageId: m.id })}
              >
                {T.queue.resend}
              </button>
            )}
          </div>
        )
      })}
      <p className="small">
        {queued.some((m) => m.delivery === "unsent" || m.delivery === "unknown") ? `${T.queue.notAuto} ` : ""}
        {T.queue.editLater}
      </p>
    </section>
  )
}
