import { T } from "../text/zh.ts"

export function Welcome() {
  return (
    <div className="welcome">
      <h2>{T.welcomeTitle}</h2>
      <p className="small">{T.welcomeHint}</p>
    </div>
  )
}
