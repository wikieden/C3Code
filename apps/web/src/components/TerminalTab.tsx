/**
 * The "Terminal" tab of an agent's panel (O2). It shows the terminal the agent runs in, if
 * it runs in one, and takes typing. It never starts a terminal. Since O3 a worker may run in
 * one (`agent.runtime`); an agent in chat has none, and the tab says so. The conversation
 * stays the first view.
 */
import type { Agent } from "@c3code/contracts"
import { useEffect, useId, useRef, useState } from "react"
import { useAnnounce } from "../a11y/live.tsx"
import { useApp } from "../app/App.tsx"
import { type Screen, TerminalFeed, type TerminalStatus } from "../terminal/feed.ts"
import type { XtermScreen } from "../terminal/xtermScreen.ts"
import { T } from "../text/zh.ts"

const statusText = (status: TerminalStatus, runtime: Agent["runtime"]): string => {
  switch (status.kind) {
    case "connecting":
      return T.terminal.connecting
    case "live":
      return T.terminal.live
    case "reconnecting":
      return T.terminal.reconnecting
    case "no-terminal":
      return runtime === "terminal" ? T.terminal.notYet : T.terminal.noTerminal
    case "disconnected":
      return T.terminal.disconnected
    case "unavailable":
      return T.terminal.unavailable
    case "session":
      return T.terminal.session
    case "exited":
      return T.terminal.exited(status.exitCode, status.signal)
  }
}

export function TerminalTab({ agent, onLeave }: { readonly agent: Agent; readonly onLeave: () => void }) {
  const { backend, teamId } = useApp()
  const announce = useAnnounce()
  const [status, setStatus] = useState<TerminalStatus>({ kind: agent.launchId === null ? "no-terminal" : "connecting" })
  const [shown, setShown] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [notSent, setNotSent] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const leave = useRef(onLeave)
  leave.current = onLeave
  const runtime = useRef(agent.runtime)
  runtime.current = agent.runtime
  const hint = useId()
  const agentId = agent.id
  const launched = agent.launchId !== null

  useEffect(() => {
    if (!launched || teamId === null) return
    let closed = false
    let loading: Promise<XtermScreen> | null = null
    let screen: XtermScreen | null = null
    // xterm.js is loaded when there is a terminal to show, and not before.
    const ready = () =>
      (loading ??= import("../terminal/xtermScreen.ts").then(({ XtermScreen }) => {
        if (closed || box.current === null) throw new Error("the tab was closed")
        setShown(true)
        screen = new XtermScreen(box.current, hint, {
          type: (data) => {
            setNotSent(false)
            feed.type(data)
          },
          resize: (cols, rows) => feed.resize(cols, rows),
          redraw: (cols, rows) => feed.redraw(cols, rows),
          leave: () => leave.current(),
        })
        return screen
      }))
    const screenOnDemand: Screen = {
      opened: async (frame, again) => {
        try {
          await (await ready()).opened(frame, again)
        } catch (error) {
          loading = null
          if (!closed) throw error
        }
      },
      print: async (data) => screen?.print(data),
      accept: (input) => screen?.accept(input),
      caughtUp: (truncated) => screen?.caughtUp(truncated),
    }
    let last: TerminalStatus["kind"] | null = null
    const feed = new TerminalFeed(backend, { teamId, agentId }, screenOnDemand, {
      status: (next) => {
        setStatus(next)
        if (next.kind !== last && next.kind !== "connecting")
          announce(statusText(next, runtime.current), { key: "terminal" })
        last = next.kind
      },
      notSent: () => {
        setNotSent(true)
        announce(T.terminal.notSent)
      },
    })
    feed.start()
    return () => {
      closed = true
      feed.close()
      screen?.dispose()
      setShown(false)
    }
  }, [backend, teamId, agentId, launched, attempt, announce, hint])

  return (
    <>
      <p className="small" data-terminal={status.kind}>
        {statusText(status, agent.runtime)}
      </p>
      {notSent && <p className="note">{T.terminal.notSent}</p>}
      {status.kind === "unavailable" && (
        <button className="btn sm self-start" onClick={() => setAttempt((n) => n + 1)}>
          {T.terminal.retry}
        </button>
      )}
      <div className={shown ? "term" : "term none"} data-source="agent" ref={box} />
      {shown && (
        <p className="small" id={hint}>
          {T.terminal.hint}
        </p>
      )}
    </>
  )
}
