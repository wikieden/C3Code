import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { App } from "./app/App.tsx"
import { LiveRegion } from "./a11y/live.tsx"
import type { Backend } from "./data/backend.ts"
import { makeRpcBackend } from "./data/rpcBackend.ts"
import { Store } from "./data/store.ts"
import "./styles/tokens.css"
import "./styles/base.css"
import "./styles/app.css"

/**
 * The development server runs on simulated data and has no C3Code server behind it. The
 * built app always talks to the server that served it; the simulated backend is not in it.
 */
const chooseBackend = async (): Promise<{ backend: Backend; scenes: ReadonlyArray<string> | null }> => {
  if (import.meta.env.DEV) {
    const mock = await import("../fixtures/mockBackend.ts")
    const scenes = await import("../fixtures/scenes.ts")
    const made = mock.makeMockBackend(mock.readOptions(location.search))
    ;(window as { c3mock?: unknown }).c3mock = { world: made.world, team: scenes.TEAM }
    // For the hands-on checks (M7 plan 5.1): `&arrive=10` lets the held backend worker go
    // after 10 seconds, so an approval arrives while the tester types. In the scene where a
    // conflict is about to arrive, both workers go, so the merge finds it.
    const search = new URLSearchParams(location.search)
    const arrive = Number(search.get("arrive") ?? 0)
    const held = search.get("scene") === "conflict-arrives" ? ["w-backend", "w-tests"] : ["w-backend"]
    if (arrive > 0) setTimeout(() => held.forEach((id) => made.world.release(scenes.TEAM, id)), arrive * 1000)
    return { backend: made.backend, scenes: scenes.SCENE_NAMES }
  }
  return { backend: makeRpcBackend(location), scenes: null }
}

const root = document.getElementById("root")
if (root === null) throw new Error("missing #root")
void chooseBackend().then(({ backend, scenes }) => {
  const store = new Store(backend)
  void store.start()
  createRoot(root).render(
    <StrictMode>
      <LiveRegion>
        <App store={store} scenes={scenes} />
      </LiveRegion>
    </StrictMode>,
  )
})
