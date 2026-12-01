import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"
import { assertNode } from "../../scripts/assert-node.ts"

assertNode("vite")

const target = `http://127.0.0.1:${process.env.M0_PORT ?? 4317}`

// Loopback only, for both the dev server and `vite preview`.
export default defineConfig({
  plugins: [react()],
  server: { host: "127.0.0.1", port: 5317, strictPort: true, proxy: { "/rpc": { target, ws: true } } },
  preview: { host: "127.0.0.1", port: 5318, strictPort: true, proxy: { "/rpc": { target, ws: true } } },
})
