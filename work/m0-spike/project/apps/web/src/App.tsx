import { useAtomSet, useAtomValue } from "@effect/atom-react"
import * as AsyncResult from "effect/reactivity/AsyncResult"
import { type FormEvent, useState } from "react"
import { addNoteAtom, notesAtom, serverInfoAtom } from "./client.ts"

let commandCounter = 0
const newCommandId = () => `web-${Date.now()}-${++commandCounter}`

export function App() {
  const notes = useAtomValue(notesAtom)
  const info = useAtomValue(serverInfoAtom)
  const addNote = useAtomSet(addNoteAtom, { mode: "promiseExit" })
  const [text, setText] = useState("")
  const [error, setError] = useState<string | null>(null)

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault()
    const value = text.trim()
    if (value === "") return
    const exit = await addNote({
      payload: { commandId: newCommandId(), text: value, origin: { source: "web", client: "m0-web" } },
    })
    if (exit._tag === "Success") {
      setText("")
      setError(null)
    } else {
      setError("Could not add the note.")
    }
  }

  return (
    <main>
      <h1>M0 trial</h1>
      <p className="meta" data-testid="server-info">
        {AsyncResult.match(info, {
          onInitial: () => "Connecting to the server…",
          onFailure: () => "Server unavailable",
          onSuccess: ({ value }) => `Server: Node ${value.node} · SQLite ${value.sqlite} · pid ${value.pid}`,
        })}
      </p>
      <form onSubmit={onSubmit}>
        <label htmlFor="note">Note</label>
        <input id="note" value={text} maxLength={500} onChange={(e) => setText(e.target.value)} />
        <button type="submit">Add</button>
      </form>
      {error !== null && <p role="alert">{error}</p>}
      {AsyncResult.match(notes, {
        onInitial: () => <p className="meta">Loading notes…</p>,
        onFailure: () => <p role="alert">Live updates stopped.</p>,
        onSuccess: ({ value }) =>
          value.length === 0 ? (
            <p className="meta">No notes yet.</p>
          ) : (
            <ol data-testid="notes">
              {value.map((note) => (
                <li key={note.id} data-seq={note.seq}>
                  <span className="tag">{note.source}</span> {note.text}
                </li>
              ))}
            </ol>
          ),
      })}
    </main>
  )
}
