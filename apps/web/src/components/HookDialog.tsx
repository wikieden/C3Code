/**
 * O7: installs or removes C3Code's hook. It first shows every file that changes, as
 * `pnpm c3code hooks` does, and changes nothing until the user confirms. The server then makes
 * exactly those changes, or none if the files are others by now.
 */
import type { HookAction, HookApplied, HookChanges, Provider } from "@c3code/contracts"
import { useCallback, useEffect, useId, useRef, useState } from "react"
import { useApp } from "../app/App.tsx"
import { PROVIDER_NAME, T } from "../text/zh.ts"
import { useModal } from "./Dialog.tsx"

export interface HookRequest {
  readonly provider: Provider
  readonly action: HookAction
}

type Step =
  | { readonly at: "looking" }
  | { readonly at: "shown"; readonly changes: HookChanges }
  | { readonly at: "working"; readonly changes: HookChanges }
  | { readonly at: "done"; readonly applied: HookApplied }
  | { readonly at: "failed"; readonly text: string }

interface Props {
  readonly request: HookRequest | null
  readonly onClose: () => void
  readonly onApplied: () => void
}

export function HookDialog({ request, onClose, onApplied }: Props) {
  const { backend } = useApp()
  const ref = useModal(request !== null)
  const [step, setStep] = useState<Step>({ at: "looking" })
  /** Counts what was asked, so an answer that comes after the dialog closed is dropped. */
  const asked = useRef(0)
  const id = useId()

  const look = useCallback(
    async ({ provider, action }: HookRequest) => {
      const mine = ++asked.current
      setStep({ at: "looking" })
      const answer = await backend.planHooks(provider, action)
      if (asked.current !== mine) return
      setStep(
        answer.ok ? { at: "shown", changes: answer.result } : { at: "failed", text: T.hooks.failed(answer.reason) },
      )
    },
    [backend],
  )
  useEffect(() => {
    if (request !== null) return void look(request)
    // Closed: the next time starts with nothing from this one.
    asked.current++
    setStep({ at: "looking" })
  }, [request, look])

  // A pressed button goes away with its step: the focus stays in the dialog, on "close".
  const close = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const inside = ref.current?.querySelector(":focus") ?? null
    if (request !== null && inside === null) close.current?.focus()
  }, [step.at, request, ref])

  const apply = async (changes: HookChanges) => {
    const mine = ++asked.current
    setStep({ at: "working", changes })
    const answer = await backend.applyHooks(changes)
    // Read again in every case: a failure may have come after the first file.
    onApplied()
    if (asked.current !== mine) return
    setStep(answer.ok ? { at: "done", applied: answer.result } : { at: "failed", text: T.hooks.partly(answer.reason) })
  }

  const name = request === null ? "" : PROVIDER_NAME[request.provider]
  const action = request?.action ?? "install"
  const busy = step.at === "looking" || step.at === "working"
  return (
    <dialog
      ref={ref}
      className="wide"
      data-hook-step={step.at}
      aria-labelledby={`${id}-t`}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
    >
      <h2 id={`${id}-t`}>{T.hooks.title(action, name)}</h2>
      <div className="stack" aria-live="polite" aria-busy={busy}>
        {step.at === "looking" && <p>{T.hooks.looking}</p>}
        {(step.at === "shown" || step.at === "working") && <Shown changes={step.changes} />}
        {step.at === "working" && <p>{T.hooks.working}</p>}
        {step.at === "failed" && <p className="note">{step.text}</p>}
        {step.at === "done" && (
          <>
            <p>{T.hooks.done(action, name, step.applied.info.setup)}</p>
            {step.applied.kept.length > 0 && (
              <>
                <p>{T.hooks.kept}</p>
                <Paths paths={step.applied.kept} />
              </>
            )}
          </>
        )}
      </div>
      <div className="acts">
        <button ref={close} className="btn" autoFocus onClick={onClose}>
          {step.at === "shown" && step.changes.files.length > 0 ? T.hooks.cancel : T.hooks.close}
        </button>
        {step.at === "failed" && request !== null && (
          <button className="btn" onClick={() => void look(request)}>
            {T.hooks.again}
          </button>
        )}
        {step.at === "shown" && step.changes.files.length > 0 && (
          <button
            className={`btn ${action === "install" ? "primary" : "danger"}`}
            onClick={() => void apply(step.changes)}
          >
            {T.hooks.confirm[action]}
          </button>
        )}
      </div>
    </dialog>
  )
}

const Paths = ({ paths }: { readonly paths: ReadonlyArray<string> }) => (
  <ul className="files">
    {paths.map((path) => (
      <li key={path}>
        <code>{path}</code>
      </li>
    ))}
  </ul>
)

function Shown({ changes }: { readonly changes: HookChanges }) {
  if (changes.files.length === 0) return <p>{T.hooks.nothing}</p>
  const notes = changes.action === "install" ? T.hooks.installNotes(changes.events) : T.hooks.uninstallNotes
  return (
    <>
      <p>{T.hooks.files}</p>
      <ul className="files">
        {changes.files.map((file) => (
          <li key={file.path}>
            {T.hooks.change[file.change]} <code>{file.path}</code>
            {file.copy !== null && <span className="small block">{T.hooks.copy(file.copy)}</span>}
          </li>
        ))}
      </ul>
      {notes.map((note) => (
        <p key={note} className="small">
          {note}
        </p>
      ))}
    </>
  )
}
