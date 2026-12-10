import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"
import { xtermCsp } from "./build/xtermCsp.ts"

/**
 * Loopback only. `pnpm dev` serves the app on simulated data (the mock backend), with no
 * C3Code server. With a real server the built files are served by the server itself, at the
 * same address, so its Host and Origin checks apply as they are (M7 plan 3.1). There is no
 * proxy here: a proxy that rewrote Origin would get used to going around those checks.
 */
export default defineConfig({
  plugins: [react(), xtermCsp()],
  server: { host: "127.0.0.1", port: 5417, strictPort: true },
  preview: { host: "127.0.0.1", port: 5418, strictPort: true },
  build: { sourcemap: false },
})
