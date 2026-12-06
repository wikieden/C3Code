/**
 * The screen reader's status line (ui-design 2, M7 plan 2.3). It is in the page from the
 * start, because a live region added later is often not read. It is `polite`: it waits for
 * the reader to finish and never moves focus. Every message is also kept, so tests can
 * check what was announced.
 */
import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from "react"

type Announce = (text: string) => void
const LiveContext = createContext<Announce>(() => {})

export const useAnnounce = () => useContext(LiveContext)

export function LiveRegion({ children }: { readonly children: ReactNode }) {
  const [text, setText] = useState("")
  const flip = useRef(false)
  const announce = useCallback((next: string) => {
    // The same words twice in a row are still a new announcement.
    flip.current = !flip.current
    setText(flip.current ? next : `${next}​`)
    ;(window as { __c3announced?: Array<string> }).__c3announced?.push(next)
  }, [])
  return (
    <LiveContext.Provider value={announce}>
      {children}
      <div className="sr" role="status" aria-live="polite" aria-atomic="true" id="live">
        {text}
      </div>
    </LiveContext.Provider>
  )
}
