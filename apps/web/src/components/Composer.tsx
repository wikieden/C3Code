/**
 * The message box and the queue above it (ui-design 2, 4.1, 5).
 *
 *   - Enter sends, Shift+Enter is a new line; Enter that confirms an input method's choice
 *     never sends (a11y/enter.ts).
 *   - While the team works, messages to the lead queue for its next turn. "Send now" is
 *     offered only to an agent that can take a message mid-turn; in v0.1 none can.
 *   - With an empty box while the team works, the send button stops the team, after a
 *     confirmation. Nothing here stops anything without one.
 *   - Editing a queued message swaps it with what is in the box; sending replaces the queued
 *     text (M7 3.3), and the box gets back what it had. Cancelling swaps back.
 */
import { useId, useRef, useState, type Ref } from "react"
import { EnterGuard } from "../a11y/enter.ts"
import { useAnnounce } from "../a11y/live.tsx"
import { useApp } from "../app/App.tsx"
import { newTeamId } from "../data/store.ts"
import {
  agentName,
  canSendNow,
  choices,
  editable,
  isDirect,
  leadNotices,
  mainOf,
  queuedForMain,
  sentTo,
} from "../model/team.ts"
import { PROVIDER_NAME, T, wordsOf } from "../text/zh.ts"
import { ConfirmStop } from "./Dialog.tsx"
import { Notices } from "./Notices.tsx"

const MAX_HEIGHT = 180

const grow = (t: HTMLTextAreaElement) => {
  t.style.height = "auto"
  t.style.height = `${Math.min(t.scrollHeight, MAX_HEIGHT)}px`
}

export function Composer({ ref }: { readonly ref?: Ref<HTMLTextAreaElement> }) {
  const { team, providers, act, create, newMode, setNewMode } = useApp()
  const announce = useAnnounce()
  const [text, setText] = useState("")
  const [hint, setHint] = useState<string | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [editing, setEditing] = useState<{ readonly messageId: string; readonly draft: string } | null>(null)
  // v0.1.2: a new task goes to one agent, or to a team through its lead.
  const alone = newMode === "direct"
  const direct = team === null ? alone : isDirect(team.team)
  const words = wordsOf(direct ? { mode: "direct" } : null)
  const leadChoices = choices(providers, alone ? "solo" : "lead").filter((c) => c.allowed)
  const [leadPick, setLeadPick] = useState<string | null>(null)
  const [leadTerminal, setLeadTerminal] = useState(false)
  const guard = useRef(new EnterGuard())
  const box = useRef<HTMLTextAreaElement | null>(null)
  const id = useId()

  const lead = team === null ? undefined : mainOf(team.team)
  const chosenLead = (leadChoices.find((c) => c.entry.provider === leadPick) ?? leadChoices[0])?.entry.provider ?? null
  // O5-3: chat by default; a terminal only for a lead whose own CLI can run in one here.
  const leadCanTerminal = providers.some((p) => p.provider === chosenLead && p.terminal)
  const inTerminal = leadCanTerminal && leadTerminal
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
      const outcome = await create(
        newTeamId(),
        alone
          ? {
              _tag: "StartDirect",
              task: value,
              provider: chosenLead,
              ...(inTerminal ? { runtime: "terminal" as const } : {}),
            }
          : {
              _tag: "CreateTeam",
              goal: value,
              lead: chosenLead,
              ...(inTerminal ? { leadRuntime: "terminal" as const } : {}),
            },
      )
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
    if (editing !== null) {
      setBusy(true)
      const outcome = await act({ _tag: "EditQueuedMessage", messageId: editing.messageId, text: value })
      setBusy(false)
      if (outcome.ok) {
        setText(editing.draft)
        setEditing(null)
        announce(T.live.edited)
      }
      return
    }
    setBusy(true)
    const outcome = await act(
      direct && lead !== undefined
        ? { _tag: "SendToAgent", agentId: lead.id, text: value }
        : { _tag: "SendToLead", text: value },
    )
    setBusy(false)
    if (outcome.ok) {
      setText("")
      setHint(null)
      announce(working ? T.live.queued : T.live.sent)
      if (box.current !== null) requestAnimationFrame(() => box.current !== null && grow(box.current))
    }
  }

  const showStop = team !== null && working && text.trim() === "" && editing === null
  const placeholder =
    team !== null ? words.composerPlaceholder : alone ? T.composerPlaceholderDirect : T.composerPlaceholderNew
  const queued = team === null ? [] : queuedForMain(team.team)

  return (
    <>
      {queued.length > 0 && team !== null && (
        <Queue
          editing={editing?.messageId ?? null}
          onEdit={(messageId, value) => {
            setEditing({ messageId, draft: editing?.draft ?? text })
            setText(value)
            requestAnimationFrame(() => box.current?.focus())
          }}
          onCancel={() => {
            if (editing === null) return
            setText(editing.draft)
            setEditing(null)
            box.current?.focus()
          }}
        />
      )}
      {team === null && (
        <fieldset className="modes">
          <legend className="sr">{T.mode.label}</legend>
          {(["direct", "team"] as const).map((mode) => (
            <label key={mode} htmlFor={`${id}-${mode}`} data-mode={mode}>
              <input
                id={`${id}-${mode}`}
                type="radio"
                name={`${id}-mode`}
                checked={newMode === mode}
                onChange={() => setNewMode(mode)}
              />
              {T.mode[mode]}
            </label>
          ))}
        </fieldset>
      )}
      <div className="composer">
        <label className="sr" htmlFor={`${id}-box`}>
          {team === null ? placeholder : words.composerLabel}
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
          placeholder={placeholder}
          aria-describedby={
            [hint === null ? null : `${id}-hint`, editing === null ? null : "queue-editing"]
              .filter((x) => x !== null)
              .join(" ") || undefined
          }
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
              {words.leadLabel}{" "}
              <select value={chosenLead ?? ""} onChange={(e) => setLeadPick(e.target.value)}>
                {leadChoices.map((c) => (
                  <option key={c.entry.provider} value={c.entry.provider}>
                    {PROVIDER_NAME[c.entry.provider]}
                  </option>
                ))}
              </select>
              {leadCanTerminal && (
                <RuntimeSelect
                  label={T.runtime.of(words.leadLabel)}
                  terminal={leadTerminal}
                  onChange={setLeadTerminal}
                  data={alone ? "agent" : "lead"}
                />
              )}
            </label>
          ) : (
            lead !== undefined && (
              <span className="small" title={words.leadFixed}>
                {words.leadLabel}：{PROVIDER_NAME[lead.provider]}
              </span>
            )
          )}
          <span className="small">
            {T.permission}：{T.permissionAsk}
          </span>
          <span className="grow" />
          {showStop ? (
            <button className="btn icon send danger" aria-label={words.stopTeam} onClick={() => setConfirming(true)}>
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
        <Notices
          lines={leadNotices(
            providers.find((p) => p.provider === chosenLead),
            inTerminal,
          )}
          id={`${id}-n`}
          direct={alone}
        />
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

/** O5-3: chat or terminal for one agent, before it starts. */
export function RuntimeSelect({
  label,
  terminal,
  onChange,
  data,
}: {
  readonly label: string
  readonly terminal: boolean
  readonly onChange: (terminal: boolean) => void
  readonly data: string
}) {
  return (
    <select
      aria-label={label}
      data-runtime={data}
      value={terminal ? "terminal" : "chat"}
      onChange={(e) => onChange(e.target.value === "terminal")}
    >
      <option value="chat">{T.runtime.chat}</option>
      <option value="terminal">{T.runtime.terminal}</option>
    </select>
  )
}

function Queue({
  editing,
  onEdit,
  onCancel,
}: {
  readonly editing: string | null
  readonly onEdit: (messageId: string, text: string) => void
  readonly onCancel: () => void
}) {
  const { team, act } = useApp()
  if (team === null) return null
  const queued = queuedForMain(team.team)
  const lead = mainOf(team.team)
  const canResend = team.team.status === "active" && lead?.process === "running"
  return (
    <section className="queue" aria-label={T.queue.region}>
      {queued.map((m) => {
        const text = (m.body as { text?: unknown } | null)?.text
        const value = typeof text === "string" ? text : ""
        const to = sentTo(m)
        const agent = to === null ? undefined : team.team.agents[to]
        const own = to === null && editable(m)
        return (
          <div className="qmsg" key={m.id} data-delivery={m.delivery} data-editing={editing === m.id || undefined}>
            <span className="small">
              {m.delivery === "queued" || m.delivery === "sending"
                ? T.queue.queued
                : m.delivery === "unknown"
                  ? T.queue.unknown
                  : T.queue.unsent}
              {agent !== undefined && ` · ${T.queue.toAgent(agentName(team.team, agent))}`}
            </span>
            <span className="grow clip">{value}</span>
            {(m.delivery === "unsent" || m.delivery === "unknown") && (
              <button
                className="btn sm"
                disabled={!canResend}
                onClick={() => void act({ _tag: "ResendMessage", messageId: m.id })}
              >
                {T.queue.resend}
              </button>
            )}
            {own && editing !== m.id && (
              <button className="btn sm" aria-label={`${T.queue.edit}：${value}`} onClick={() => onEdit(m.id, value)}>
                {T.queue.edit}
              </button>
            )}
            {own && (
              <button
                className="btn sm"
                aria-label={`${T.queue.remove}：${value}`}
                onClick={() => {
                  if (editing === m.id) onCancel()
                  void act({ _tag: "DeleteQueuedMessage", messageId: m.id })
                }}
              >
                {T.queue.remove}
              </button>
            )}
          </div>
        )
      })}
      {editing !== null && (
        <p className="small" id="queue-editing">
          {T.queue.editing}{" "}
          <button className="btn sm" onClick={onCancel}>
            {T.queue.cancelEdit}
          </button>
        </p>
      )}
      {queued.some((m) => m.delivery === "unsent" || m.delivery === "unknown") && (
        <p className="small">{T.queue.notAuto}</p>
      )}
    </section>
  )
}
