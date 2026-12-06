/**
 * The right panel, one view at a time (ui-design 2): team messages, one agent, the conflict
 * comparison, or the merged changes. Opening it moves focus to its heading; closing it (or
 * Esc) returns focus to where it was opened from (App.tsx).
 */
import type { Agent, Team } from "@c3code/contracts"
import { useEffect, useRef, useState, type KeyboardEvent } from "react"
import { useApp } from "../app/App.tsx"
import type { FileChange } from "../data/gitShapes.ts"
import { agentName, agentStatus, taskTitle } from "../model/team.ts"
import { PROVIDER_NAME, ROLE_NAME, STATUS, STATUS_ICON, T } from "../text/zh.ts"

export type PanelView =
  | { readonly kind: "messages" }
  | { readonly kind: "agent"; readonly agentId: string }
  | { readonly kind: "conflict" }
  | { readonly kind: "merged" }

export function Panel({ view }: { readonly view: PanelView }) {
  const { team, closePanel } = useApp()
  const heading = useRef<HTMLHeadingElement>(null)
  const key = view.kind === "agent" ? `agent:${view.agentId}` : view.kind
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
          ? T.panel.merged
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
      {view.kind === "agent" && agent !== undefined && <AgentView team={team.team} agent={agent} />}
      {view.kind === "conflict" && <ConflictView />}
      {view.kind === "merged" && <Changes changes={team.git?.merged ?? null} team={team.team} />}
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
                ` · ${m.delivery === "queued" ? T.queue.queued : m.delivery === "unknown" ? T.queue.unknown : m.delivery === "sending" ? T.queue.queued : T.queue.unsent}`}
            </b>
            {/* Agent and user text is shown as text, never as markup. */}
            <span className="pre">{bodyText(m.body)}</span>
          </li>
        ))}
      </ol>
    </div>
  )
}

const TABS = ["task", "messages", "changes", "process"] as const
type Tab = (typeof TABS)[number]

function AgentView({ team, agent }: { readonly team: Team; readonly agent: Agent }) {
  const { team: state } = useApp()
  const [tab, setTab] = useState<Tab>("task")
  const refs = useRef<Record<string, HTMLButtonElement | null>>({})
  const status = agentStatus(team, agent, state?.git ?? null)
  const task = team.approved?.plan.tasks.find((t) => t.taskId === agent.taskId)
  const changes =
    state?.git === null || state?.git === undefined ? null : state.git.changes.filter((c) => c.taskId === agent.taskId)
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
      <div className="pbody" role="tabpanel" id="tab-body" aria-labelledby={`tab-${tab}`} tabIndex={0}>
        {tab === "task" &&
          (task === undefined ? (
            <p className="small">{ROLE_NAME[agent.role]}</p>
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
        {tab === "messages" && <Messages team={team} only={agent.id} />}
        {tab === "changes" &&
          (changes === null ? (
            <p className="small">{T.panel.gitLater}</p>
          ) : (
            <Changes changes={changes} team={team} bare />
          ))}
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
            <dl className="facts">
              <dt>{T.capability.gate}</dt>
              <dd data-gate={caps.gateStrength}>
                <code>{caps.gateStrength}</code> · {T.gate[caps.gateStrength]}
              </dd>
              <dt>{T.capability.resume}</dt>
              <dd>{caps.resumesSession ? T.capability.resumeYes : T.capability.resumeNo}</dd>
              <dt>{T.capability.midTurn}</dt>
              <dd>{T.capability.midTurnNo}</dd>
              <dt>{T.capability.approvals}</dt>
              <dd>{caps.approvalKinds.map((k) => T.approvalKind[k]).join("、")}</dd>
              <dt>{T.capability.denyNote}</dt>
              <dd>{caps.denyNoteInReply ? T.capability.denyNoteInReply : T.capability.denyNoteNext}</dd>
              <dt>{T.capability.roles}</dt>
              <dd>{caps.roles.map((r) => ROLE_NAME[r]).join("、")}</dd>
            </dl>
            <p className="small">{T.panel.stopOneLater}</p>
          </>
        )}
      </div>
    </>
  )
}

function Changes({
  changes,
  team,
  bare = false,
}: {
  readonly changes: ReadonlyArray<FileChange> | null
  readonly team: Team
  readonly bare?: boolean
}) {
  const content =
    changes === null ? (
      <p className="small">{T.panel.gitLater}</p>
    ) : changes.length === 0 ? (
      <p className="small">{T.panel.noChanges}</p>
    ) : (
      <>
        {!bare && <p className="small">{T.panel.sourceNote}</p>}
        {changes.map((c) => (
          <details className="diff" key={`${c.taskId}:${c.path}`} open>
            <summary>
              <code>{c.path}</code> <span className="small">· {T.panel.source(taskTitle(team, c.taskId))}</span>
            </summary>
            {c.lines.map((l, i) => (
              <div key={i} className={l.kind === "add" ? "a" : l.kind === "del" ? "d" : ""}>
                <span aria-label={l.kind === "add" ? "新增" : l.kind === "del" ? "删除" : undefined}>
                  {l.kind === "add" ? "+ " : l.kind === "del" ? "- " : "  "}
                </span>
                {l.text}
              </div>
            ))}
          </details>
        ))}
      </>
    )
  return bare ? content : <div className="pbody">{content}</div>
}

function ConflictView() {
  const { team } = useApp()
  const conflict = team?.git?.conflict ?? null
  if (team === null || conflict === null) return <div className="pbody small">{T.panel.gitLater}</div>
  return (
    <div className="pbody">
      <p>
        <code>{conflict.path}</code>
      </p>
      {conflict.sides.map((side) => (
        <section key={side.taskId} className="diff">
          <h3 className="owner">{T.panel.source(taskTitle(team.team, side.taskId))}</h3>
          <div className="pre">{side.text}</div>
        </section>
      ))}
      {conflict.proposal !== null && (
        <blockquote className="quote" data-source="agent">
          <span className="by">{T.stream.quote("主 agent")}</span>
          <p>{conflict.proposal}</p>
        </blockquote>
      )}
      <p className="small">{T.tray.conflictBody}</p>
    </div>
  )
}
