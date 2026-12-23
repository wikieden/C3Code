/**
 * The right panel, one view at a time (ui-design 2): team messages, one agent, the conflict
 * comparison, or the merged changes. Opening it moves focus to its heading; closing it (or
 * Esc) returns focus to where it was opened from (App.tsx).
 */
import type { Agent, ChangesView, Team } from "@c3code/contracts"
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react"
import { EnterGuard } from "../a11y/enter.ts"
import { useAnnounce } from "../a11y/live.tsx"
import { useApp } from "../app/App.tsx"
import { agentName, agentStatus, diffFiles, diffPartEnd, gateOf, isDirect, taskTitle } from "../model/team.ts"
import { PROVIDER_NAME, ROLE_NAME, STATUS, STATUS_ICON, T, wordsOf } from "../text/zh.ts"
import { ConfirmStop, ConfirmStopAgent } from "./Dialog.tsx"
import { TerminalState } from "./TerminalState.tsx"
import { TerminalTab } from "./TerminalTab.tsx"

export type PanelView =
  | { readonly kind: "messages" }
  | { readonly kind: "agent"; readonly agentId: string; readonly tab?: "terminal" }
  | { readonly kind: "conflict" }
  | { readonly kind: "merged" }

export function Panel({ view }: { readonly view: PanelView }) {
  const { team, closePanel } = useApp()
  const heading = useRef<HTMLHeadingElement>(null)
  const key = view.kind === "agent" ? `agent:${view.agentId}:${view.tab ?? ""}` : view.kind
  useEffect(() => {
    heading.current?.focus()
  }, [key])
  if (team === null) return null
  const agent = view.kind === "agent" ? team.team.agents[view.agentId] : undefined
  const title =
    view.kind === "messages"
      ? T.panel.messages
      : view.kind === "conflict"
        ? T.panel.conflict
        : view.kind === "merged"
          ? wordsOf(team.team).panel.merged
          : agent === undefined
            ? ""
            : agentName(team.team, agent)
  return (
    <aside className="panel" aria-labelledby="panel-title">
      <header>
        <h2 id="panel-title" className="grow clip" ref={heading} tabIndex={-1}>
          {title}
        </h2>
        <button className="btn icon plain" aria-label={`${T.panel.close}（${T.esc}）`} onClick={closePanel}>
          ✕
        </button>
      </header>
      {view.kind === "messages" && <Messages team={team.team} />}
      {view.kind === "agent" && agent !== undefined && (
        <AgentView key={key} team={team.team} agent={agent} first={view.tab ?? "task"} />
      )}
      {view.kind === "conflict" && <ConflictView />}
      {view.kind === "merged" && <Changes key={team.changes?.commit ?? ""} changes={team.changes} team={team.team} />}
    </aside>
  )
}

const bodyText = (body: unknown): string => {
  if (typeof body === "string") return body
  if (body !== null && typeof body === "object") {
    const record = body as Record<string, unknown>
    for (const key of ["text", "summary", "goal", "note"])
      if (typeof record[key] === "string") return record[key] as string
  }
  return JSON.stringify(body)
}

function Messages({ team, only }: { readonly team: Team; readonly only?: string }) {
  const list = team.messages.filter((m) => only === undefined || m.to === only)
  const name = (id: string) => {
    const a = team.agents[id]
    return a === undefined ? id : agentName(team, a)
  }
  if (list.length === 0) return <div className="pbody small">{T.panel.noMessages}</div>
  return (
    <div className="pbody" tabIndex={0} aria-label={T.panel.messages}>
      <ol className="list plain">
        {list.map((m) => (
          <li key={m.id} className={`msg${m.kind === "question" ? " ask" : ""}`}>
            <b>
              {T.panel.to(name(m.to))} · {m.kind}
              {m.delivery !== "delivered" &&
                ` · ${m.delivery === "queued" || m.delivery === "sending" ? T.queue.queued : m.delivery === "unknown" ? T.queue.unknown : m.delivery === "deleted" ? T.queue.deleted : T.queue.unsent}`}
            </b>
            {/* Agent and user text is shown as text, never as markup. */}
            <span className="pre">{bodyText(m.body)}</span>
          </li>
        ))}
      </ol>
    </div>
  )
}

const TABS = ["task", "messages", "changes", "terminal", "process"] as const
type Tab = (typeof TABS)[number]

function AgentView({ team, agent, first }: { readonly team: Team; readonly agent: Agent; readonly first: Tab }) {
  const { act, now, providers } = useApp()
  // A direct task is its agent: the message box writes to it, and stopping it stops the task.
  const direct = isDirect(team)
  const gate = gateOf(agent, providers)
  const [tab, setTab] = useState<Tab>(first)
  const [confirming, setConfirming] = useState(false)
  const refs = useRef<Record<string, HTMLButtonElement | null>>({})
  const status = agentStatus(team, agent, now)
  const task = team.approved?.plan.tasks.find((t) => t.taskId === agent.taskId)
  const stoppable =
    agent.role !== "lead" &&
    team.status === "active" &&
    !agent.stopRequested &&
    !["stopped", "interrupted", "finished"].includes(agent.process)
  const onKey = (e: KeyboardEvent) => {
    const at = TABS.indexOf(tab)
    const next =
      e.key === "ArrowRight"
        ? (at + 1) % TABS.length
        : e.key === "ArrowLeft"
          ? (at + TABS.length - 1) % TABS.length
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? TABS.length - 1
              : -1
    if (next < 0) return
    e.preventDefault()
    setTab(TABS[next]!)
    refs.current[TABS[next]!]?.focus()
  }
  const caps = agent.capabilities
  return (
    <>
      <p className="small pad">
        {ROLE_NAME[agent.role]} · {PROVIDER_NAME[agent.provider]} ·{" "}
        <span className={`st ${status}`}>
          <i aria-hidden="true">{STATUS_ICON[status]}</i>
          {STATUS[status]}
        </span>
      </p>
      <div className="tabs" role="tablist" aria-label={agentName(team, agent)} onKeyDown={onKey}>
        {TABS.map((k) => (
          <button
            key={k}
            role="tab"
            id={`tab-${k}`}
            ref={(n) => {
              refs.current[k] = n
            }}
            aria-controls="tab-body"
            aria-selected={tab === k}
            tabIndex={tab === k ? 0 : -1}
            onClick={() => setTab(k)}
          >
            {T.panel.tabs[k]}
          </button>
        ))}
      </div>
      <div
        className={tab === "terminal" ? "pbody terminal" : "pbody"}
        role="tabpanel"
        id="tab-body"
        aria-labelledby={`tab-${tab}`}
        tabIndex={0}
      >
        {tab === "task" &&
          (task === undefined ? (
            <p className={direct ? "pre" : "small"}>{direct ? team.goal : ROLE_NAME[agent.role]}</p>
          ) : (
            <dl className="facts">
              <dt>{T.plan.goal}</dt>
              <dd>{task.goal}</dd>
              <dt>{T.plan.scope}</dt>
              <dd>{task.scope.join("、")}</dd>
              <dt>{T.plan.doneWhen}</dt>
              <dd>{task.doneWhen}</dd>
            </dl>
          ))}
        {tab === "messages" && (
          <>
            <Messages team={team} only={agent.id} />
            <TerminalState team={team} agent={agent} />
            {agent.role !== "lead" && !direct && team.status === "active" && <SendToAgent team={team} agent={agent} />}
          </>
        )}
        {tab === "changes" && <AgentChanges team={team} agent={agent} />}
        {tab === "terminal" && (
          <>
            <TerminalState team={team} agent={agent} />
            <TerminalTab
              key={`${agent.id}:${agent.launchId ?? ""}`}
              agent={agent}
              onLeave={() => refs.current.terminal?.focus()}
            />
          </>
        )}
        {tab === "process" && (
          <>
            <dl className="facts">
              <dt>{T.panel.pid}</dt>
              <dd>{agent.pid ?? "—"}</dd>
              <dt>{T.panel.launch}</dt>
              <dd>{agent.launchId ?? "—"}</dd>
              {team.worktrees[agent.id] !== undefined && (
                <>
                  <dt>{T.panel.worktree}</dt>
                  <dd>
                    <code>{team.worktrees[agent.id]!.path}</code>
                  </dd>
                </>
              )}
            </dl>
            <h3>{T.panel.capabilities}</h3>
            {agent.runtime === "terminal" ? (
              // O3: what the adapter declares is for the chat runtime. O6: in a terminal, its access mode and hooks decide.
              <dl className="facts">
                <dt>{T.capability.gate}</dt>
                <dd data-gate="terminal">{T.terminalAgent.gate(gate, agent.hooks === "installed")}</dd>
                <dt>{T.capability.resume}</dt>
                <dd>{wordsOf(team).terminalAgent.resume}</dd>
                <dt>{T.capability.midTurn}</dt>
                <dd>{T.terminalAgent.midTurn}</dd>
              </dl>
            ) : (
              <dl className="facts">
                <dt>{T.capability.gate}</dt>
                <dd data-gate={caps.gateStrength}>
                  <code>{caps.gateStrength}</code> · {T.gate[caps.gateStrength]}
                </dd>
                <dt>{T.capability.resume}</dt>
                <dd>{caps.resumesSession ? T.capability.resumeYes : wordsOf(team).capability.resumeNo}</dd>
                <dt>{T.capability.midTurn}</dt>
                <dd>{T.capability.midTurnNo}</dd>
                <dt>{T.capability.approvals}</dt>
                <dd>{caps.approvalKinds.map((k) => T.approvalKind[k]).join("、")}</dd>
                <dt>{T.capability.denyNote}</dt>
                <dd>{caps.denyNoteInReply ? T.capability.denyNoteInReply : T.capability.denyNoteNext}</dd>
                <dt>{T.capability.roles}</dt>
                <dd>{caps.roles.map((r) => ROLE_NAME[r]).join("、")}</dd>
              </dl>
            )}
            {agent.role !== "lead" && (
              <>
                <p className="small">
                  {agent.stopRequested ? T.panel.stopRequested : direct ? T.panel.stopTaskNote : T.panel.stopOneNote}
                </p>
                {/* aria-disabled, not disabled: focus comes back here after the dialog and must not be lost. */}
                <button
                  className="btn sm danger self-start"
                  aria-disabled={!stoppable}
                  onClick={() => stoppable && setConfirming(true)}
                >
                  {direct ? wordsOf(team).stopTeam : T.panel.stopOne}
                </button>
              </>
            )}
          </>
        )}
      </div>
      <ConfirmStop
        open={direct && confirming}
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false)
          void act({ _tag: "StopTeam" })
        }}
      />
      <ConfirmStopAgent
        who={agentName(team, agent)}
        open={!direct && confirming}
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false)
          void act({ _tag: "StopAgent", agentId: agent.id })
        }}
      />
    </>
  )
}

/** M7 3.3: a message straight to a worker or the reviewer. The lead gets the same text. */
function SendToAgent({ team, agent }: { readonly team: Team; readonly agent: Agent }) {
  const { act } = useApp()
  const announce = useAnnounce()
  const [text, setText] = useState("")
  const [busy, setBusy] = useState(false)
  const guard = useRef(new EnterGuard())
  const id = useId()
  const send = async () => {
    const value = text.trim()
    if (value === "" || busy) return
    setBusy(true)
    const outcome = await act({ _tag: "SendToAgent", agentId: agent.id, text: value })
    setBusy(false)
    if (outcome.ok) {
      setText("")
      announce(agent.turn === null ? T.live.sent : T.live.queued)
    }
  }
  return (
    <div className="stack">
      <h3>{T.panel.sendToAgent}</h3>
      <label htmlFor={`${id}-m`} className="sr">
        {T.panel.sendToAgentLabel(agentName(team, agent))}
      </label>
      <textarea
        id={`${id}-m`}
        className="field"
        rows={2}
        value={text}
        aria-describedby={`${id}-h`}
        onChange={(e) => setText(e.target.value)}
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
            void send()
          }
        }}
      />
      <p className="small" id={`${id}-h`}>
        {T.panel.sendToAgentHint}
      </p>
      <button className="btn sm self-start" disabled={busy || text.trim() === ""} onClick={() => void send()}>
        {T.send}
      </button>
    </div>
  )
}

/** One task's recorded files (M6). The diff itself is shown merged, with each file's task. */
function AgentChanges({ team, agent }: { readonly team: Team; readonly agent: Agent }) {
  const changes = useApp().team?.changes ?? null
  if (team.git === null) return <p className="small">{wordsOf(team).panel.noRepo}</p>
  if (agent.taskId === null) return <p className="small">{T.panel.noChanges}</p>
  if (isDirect(team)) return <Changes changes={changes} team={team} />
  const task = team.git.tasks[agent.taskId]
  const record = task?.record ?? null
  return (
    <>
      {record === null ? (
        <p className="small">{T.panel.notRecorded}</p>
      ) : record.changed.length === 0 ? (
        <p className="small">{T.panel.noChanges}</p>
      ) : (
        <>
          <h3>{T.panel.changedFiles}</h3>
          <ul className="files">
            {record.changed.map((f) => (
              <li key={f}>
                <code>{f}</code>
                {record.outside.includes(f) && <span className="tag">{T.panel.outsideMark}</span>}
              </li>
            ))}
          </ul>
          <p className="small">{T.panel.perAgentNote}</p>
        </>
      )}
      {task !== undefined && task.startupFiles.length > 0 && (
        <>
          <h3>{T.panel.startupFiles}</h3>
          <ul className="files">
            {task.startupFiles.map((f) => (
              <li key={f}>
                <code>{f}</code>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  )
}

function Changes({ changes, team }: { readonly changes: ChangesView | null; readonly team: Team }) {
  const files = useMemo(() => (changes === null ? [] : diffFiles(changes.diff)), [changes])
  const direct = isDirect(team)
  if (team.git === null) return <div className="pbody small">{wordsOf(team).panel.noRepo}</div>
  if (direct && team.git.merge.commit === null) return <div className="pbody small">{T.direct.empty}</div>
  if (changes === null || changes.commit === null) return <div className="pbody small">{T.panel.loading}</div>
  if (files.length === 0) return <div className="pbody small">{T.panel.noChanges}</div>
  return (
    <div className="pbody">
      {!direct && <p className="small">{T.panel.sourceNote}</p>}
      {direct && team.agents.agent?.turn != null && <p className="note">{T.direct.older}</p>}
      {changes.truncated && <p className="note">{T.panel.truncated}</p>}
      <DiffParts files={files} changes={changes} team={team} />
    </div>
  )
}

/**
 * The files are drawn a part at a time (M7 report 4, choice B). The button says how many
 * files and lines are not shown; pressing it draws the next part and moves focus to its first
 * file, so the keyboard and the screen reader carry on from there.
 */
function DiffParts({
  files,
  changes,
  team,
}: {
  readonly files: ReturnType<typeof diffFiles>
  readonly changes: ChangesView
  readonly team: Team
}) {
  const [shown, setShown] = useState(() => diffPartEnd(files, 0))
  const firstNew = useRef<number | null>(null)
  const summaries = useRef<Array<HTMLElement | null>>([])
  useEffect(() => {
    if (firstNew.current === null) return
    summaries.current[firstNew.current]?.focus()
    firstNew.current = null
  }, [shown])
  const next = diffPartEnd(files, shown)
  const left = files.slice(shown)
  return (
    <>
      {files.slice(0, shown).map((file, at) => {
        const tasks = changes.files.find((f) => f.path === file.path)?.tasks ?? []
        return (
          <details className="diff" key={file.path} open>
            <summary
              ref={(n) => {
                summaries.current[at] = n
              }}
            >
              <code>{file.path}</code>
              {tasks.length === 0 && team.from !== undefined && <span className="small"> · {T.direct.earlier}</span>}
              {tasks.length > 0 && !isDirect(team) && (
                <span className="small"> · {tasks.map((t) => T.panel.source(taskTitle(team, t))).join("、")}</span>
              )}
            </summary>
            {file.lines.map((l, i) => (
              <div key={i} className={l.kind === "add" ? "a" : l.kind === "del" ? "d" : l.kind === "hunk" ? "h" : ""}>
                <span aria-label={l.kind === "add" ? "新增" : l.kind === "del" ? "删除" : undefined}>
                  {l.kind === "add" ? "+ " : l.kind === "del" ? "- " : "  "}
                </span>
                {l.text}
              </div>
            ))}
          </details>
        )
      })}
      {left.length > 0 && (
        <button
          className="btn sm self-start"
          data-more
          onClick={() => {
            firstNew.current = shown
            setShown(next)
          }}
        >
          {T.panel.more(
            next - shown,
            left.length,
            left.reduce((n, f) => n + f.lines.length, 0),
          )}
        </button>
      )}
    </>
  )
}

type Side = ChangesView["conflict"] extends ReadonlyArray<infer F> | null ? F : never

const SideText = ({ side }: { readonly side: Side["base"] }) =>
  side === null ? (
    <p className="small">{T.panel.absent}</p>
  ) : side.binary ? (
    <p className="small">{T.panel.binary}</p>
  ) : (
    <>
      <div className="pre code">{side.text}</div>
      {side.truncated && <p className="small">{T.panel.cut}</p>}
    </>
  )

/** The conflict's three versions of each file (M6 `GetChanges`), and the lead's proposal. */
function ConflictView() {
  const { team } = useApp()
  const conflict = team?.team.git?.merge.conflict ?? null
  if (team === null || team.team.git === null) return <div className="pbody small">{T.panel.noRepo}</div>
  if (conflict === null) return <div className="pbody small">{T.panel.noChanges}</div>
  const files = team.changes?.conflict ?? null
  const lead = team.team.agents.lead
  return (
    <div className="pbody">
      {files === null ? (
        <p className="small">{T.panel.loading}</p>
      ) : (
        files.map((file) => (
          <section key={file.path} className="conflict">
            <h3>
              <code>{file.path}</code>
            </h3>
            <h4 className="owner">{T.panel.conflictOurs}</h4>
            <SideText side={file.ours} />
            <h4 className="owner">{T.panel.conflictTheirs(taskTitle(team.team, conflict.taskId))}</h4>
            <SideText side={file.theirs} />
            <details>
              <summary>{T.panel.conflictBase}</summary>
              <SideText side={file.base} />
            </details>
          </section>
        ))
      )}
      {conflict.proposal !== null && (
        <blockquote className="quote" data-source="agent">
          <span className="by">{T.stream.quote(lead === undefined ? "主 agent" : agentName(team.team, lead))}</span>
          <p>{conflict.proposal}</p>
        </blockquote>
      )}
      <p className="small">{T.tray.conflictBody}</p>
    </div>
  )
}
