/** What saving a team's result and saving a direct task's changes both ask for. */
import { useId } from "react"
import { T } from "../text/zh.ts"

export const BRANCH = /^(?!-)(?!.*\.\.)[A-Za-z0-9._/-]{1,100}$/

/** The files saving would add, each shown, and the tick that the user looked at them. */
export function NewFiles({
  title,
  files,
  seen,
  missing,
  onChange,
}: {
  readonly title: string
  readonly files: ReadonlyArray<string>
  readonly seen: boolean
  /** The user tried to save without the tick. */
  readonly missing: boolean
  readonly onChange: (seen: boolean) => void
}) {
  const id = useId()
  return (
    <fieldset className="warnings">
      <legend>{title}</legend>
      <ul className="files">
        {files.map((f) => (
          <li key={f}>
            <code>{f}</code>
          </li>
        ))}
      </ul>
      <div className="check">
        <input
          type="checkbox"
          id={id}
          checked={seen}
          aria-invalid={missing}
          onChange={(e) => onChange(e.target.checked)}
        />
        <label htmlFor={id}>{T.save.newFilesConfirm}</label>
      </div>
      {missing && (
        <p className="err" role="alert">
          {T.save.newFilesRequired}
        </p>
      )}
    </fieldset>
  )
}
