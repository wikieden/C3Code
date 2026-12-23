/** Pre-start notices (M7 plan 2.5): fixed ids from the server, turned into words here. */
import type { NoticeLine } from "../model/team.ts"
import { PROVIDER_NAME, T, wordsOf } from "../text/zh.ts"

export function Notices({
  lines,
  id,
  direct = false,
}: {
  readonly lines: ReadonlyArray<NoticeLine>
  readonly id?: string
  readonly direct?: boolean
}) {
  if (lines.length === 0) return null
  const words = wordsOf(direct ? { mode: "direct" } : null)
  return (
    <section className="notices" aria-labelledby={id === undefined ? undefined : `${id}-h`}>
      <h3 id={id === undefined ? undefined : `${id}-h`}>{T.beforeStartTitle}</h3>
      <ul>
        {lines.map((line) => (
          <li key={`${line.id}:${line.provider ?? ""}`} data-notice={line.id}>
            {line.id === "cost"
              ? words.costNote
              : words.notice[line.id](line.provider === null ? "" : PROVIDER_NAME[line.provider], line.gate)}
          </li>
        ))}
      </ul>
    </section>
  )
}
