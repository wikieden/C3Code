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
