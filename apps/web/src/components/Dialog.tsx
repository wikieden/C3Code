/**
 * Confirmation before stopping the whole team, or one agent (M7 3.3). A native modal dialog:
 * it keeps focus inside, Esc cancels it (and stops nothing), and focus returns to where it
 * was opened from.
 */
import { useEffect, useId, useRef } from "react"
import { useApp } from "../app/App.tsx"
import { T, wordsOf } from "../text/zh.ts"

interface ConfirmProps {
  readonly open: boolean
  readonly onCancel: () => void
  readonly onConfirm: () => void
}

export const ConfirmStop = (props: ConfirmProps) => (
  <Confirm {...props} text={wordsOf(useApp().team?.team ?? null).confirmStop} />
)

export const ConfirmStopAgent = ({ who, ...props }: ConfirmProps & { readonly who: string }) => (
  <Confirm {...props} text={{ ...T.confirmStopAgent, title: T.confirmStopAgent.title(who) }} />
)

/** Shows a native modal dialog while `open`, and gives focus back when it closes. */
export const useModal = (open: boolean) => {
  const ref = useRef<HTMLDialogElement>(null)
  const back = useRef<HTMLElement | null>(null)
  useEffect(() => {
    const dialog = ref.current
    if (dialog === null) return
    if (open && !dialog.open) {
      back.current = document.activeElement as HTMLElement | null
      dialog.showModal()
    }
    if (!open && dialog.open) {
      dialog.close()
      back.current?.focus()
    }
  }, [open])
  return ref
}

function Confirm({
  open,
  onCancel,
  onConfirm,
  text,
}: ConfirmProps & {
  readonly text: { readonly title: string; readonly body: string; readonly confirm: string; readonly cancel: string }
}) {
  const ref = useModal(open)
  const id = useId()
  return (
    <dialog
      ref={ref}
      aria-labelledby={`${id}-t`}
      aria-describedby={`${id}-b`}
      onCancel={(e) => {
        e.preventDefault()
        onCancel()
      }}
    >
      <h2 id={`${id}-t`}>{text.title}</h2>
      <p id={`${id}-b`}>{text.body}</p>
      <div className="acts">
        <button className="btn" autoFocus onClick={onCancel}>
          {text.cancel}
        </button>
        <button className="btn danger" onClick={onConfirm}>
          {text.confirm}
        </button>
      </div>
    </dialog>
  )
}
