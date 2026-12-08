/**
 * The screen reader's status line (ui-design 2, M7 plan 2.3). It is in the page from the
 * start, because a live region added later is often not read. It is `polite`: it waits for
 * the reader to finish and never moves focus.
 *
 * One region keeps only its last text, so announcements are queued (M7 round-1 finding:
 * an agent's new status replaced "handled" 14 ms later, and a new item and a status set in
 * the same render left only the status). Each text stays at least HOLD_MS. What the user
 * must hear (a new item, "handled", an outcome) goes before agents' statuses; a status
 * carries a key, and a newer status with the same key replaces one still waiting.
 *
 * Every call is also kept in `window.c3announced`, and every text shown, with its time, in
 * `window.c3shown`, when a test asks for them.
 */
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react"

type Announce = (text: string, options?: { readonly key?: string }) => void
const LiveContext = createContext<Announce>(() => {})

export const useAnnounce = () => useContext(LiveContext)

/** How long a text stays before the next one replaces it, so a reader can get to it. */
export const HOLD_MS = 1500

interface Waiting {
  readonly text: string
  readonly key: string | null
}

/** Adds an announcement: unkeyed ones before every keyed one; a keyed one replaces its key. */
export const enqueue = (queue: ReadonlyArray<Waiting>, next: Waiting): ReadonlyArray<Waiting> => {
  if (next.key !== null) return [...queue.filter((w) => w.key !== next.key), next]
  const at = queue.findIndex((w) => w.key !== null)
  return at === -1 ? [...queue, next] : [...queue.slice(0, at), next, ...queue.slice(at)]
}

export function LiveRegion({ children }: { readonly children: ReactNode }) {
  const [text, setText] = useState("")
  const flip = useRef(false)
  const queue = useRef<ReadonlyArray<Waiting>>([])
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const pump = useCallback(() => {
    timer.current = null
    const [next, ...rest] = queue.current
    if (next === undefined) return
    queue.current = rest
    // The same words twice in a row are still a new announcement.
    flip.current = !flip.current
    setText(flip.current ? next.text : `${next.text}​`)
    ;(window as { c3shown?: Array<{ text: string; at: number }> }).c3shown?.push({
      text: next.text,
      at: performance.now(),
    })
    timer.current = setTimeout(pump, HOLD_MS)
  }, [])

  const announce = useCallback<Announce>(
    (next, options) => {
      ;(window as { c3announced?: Array<string> }).c3announced?.push(next)
      queue.current = enqueue(queue.current, { text: next, key: options?.key ?? null })
      if (timer.current === null) pump()
    },
    [pump],
  )

  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current)
    },
    [],
  )

  return (
    <LiveContext.Provider value={announce}>
      {children}
      <div className="sr" role="status" aria-live="polite" aria-atomic="true" id="live">
        {text}
      </div>
    </LiveContext.Provider>
  )
}
