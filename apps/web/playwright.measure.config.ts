import { defineConfig } from "@playwright/test"
import base from "./playwright.config.ts"

/**
 * e2e/long.spec.ts on a production build of React with the simulated world in it
 * (vite.measure.config.ts), on port 5420:
 *
 *   MEASURE=1 pnpm exec playwright test -c playwright.measure.config.ts
 */
export default defineConfig({
  ...base,
  testMatch: "long.spec.ts",
  workers: 1,
  use: { ...base.use, baseURL: "http://127.0.0.1:5420" },
  webServer: {
    command: "pnpm exec vite build -c vite.measure.config.ts && pnpm exec vite preview -c vite.measure.config.ts",
    url: "http://127.0.0.1:5420",
    reuseExistingServer: false,
    timeout: 120_000,
  },
})
