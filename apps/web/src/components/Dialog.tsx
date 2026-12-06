/**
 * Confirmation before stopping the whole team. A native modal dialog: it keeps focus
 * inside, Esc cancels it (and stops nothing), and focus returns to where it was opened from.
 */
import { useEffect, useId, useRef } from "react"
import { T } from "../text/zh.ts"

export function ConfirmStop({
  open,
  onCancel,
  onConfirm,
}: {
  readonly open: boolean
  readonly onCancel: () => void
  readonly onConfirm: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const back = useRef<HTMLElement | null>(null)
  const id = useId()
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
      <h2 id={`${id}-t`}>{T.confirmStop.title}</h2>
      <p id={`${id}-b`}>{T.confirmStop.body}</p>
      <div className="acts">
        <button className="btn" autoFocus onClick={onCancel}>
          {T.confirmStop.cancel}
        </button>
        <button className="btn danger" onClick={onConfirm}>
          {T.confirmStop.confirm}
        </button>
      </div>
    </dialog>
  )
}
