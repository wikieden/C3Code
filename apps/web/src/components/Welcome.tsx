import { useApp } from "../app/App.tsx"
import { T } from "../text/zh.ts"

export function Welcome() {
  const direct = useApp().newMode === "direct"
  return (
    <div className="welcome">
      <h2>{direct ? T.welcomeDirectTitle : T.welcomeTitle}</h2>
      <p className="small">{direct ? T.welcomeDirectHint : T.welcomeHint}</p>
    </div>
  )
}
