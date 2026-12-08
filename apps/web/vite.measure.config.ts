import { defineConfig, mergeConfig } from "vite"
import base from "./vite.config.ts"

/**
 * Measurement only (M7 report 4): the production build of React with the simulated world in
 * it, so e2e/long.spec.ts can time what a user would get. The development build of React
 * logs and compares every component's props while rendering, which on the long scene took
 * more than a second by itself. Built into work/, never shipped: `pnpm build` and its
 * checkDist are unchanged.
 */
export default mergeConfig(
  base,
  defineConfig({
    define: { "import.meta.env.DEV": "true" },
    build: { outDir: "../../work/m7-measure/dist", emptyOutDir: true },
    preview: { port: 5420 },
  }),
)
