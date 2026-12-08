import { defineConfig, devices } from "@playwright/test"

/**
 * End-to-end tests on the simulated backend (the Vite development server). The browsers
 * are Chromium and WebKit (M7 plan, decisions 3 and 8). The data layer against a real
 * C3Code server is in test/server.test.ts; the built app on a real server in e2e-server/.
 *
 * The tests run their own development server on E2E_PORT (5419), so a `pnpm dev` the user
 * has open on 5417 is left alone.
 */
const port = Number(process.env.E2E_PORT ?? 5419)

export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  forbidOnly: true,
  retries: 0,
  workers: 4,
  reporter: [["list"]],
  outputDir: "../../work/m7-e2e/results",
  use: { baseURL: `http://127.0.0.1:${port}`, trace: "off", locale: "zh-CN" },
  webServer: {
    command: `pnpm exec vite --strictPort --port ${port}`,
    url: `http://127.0.0.1:${port}`,
    reuseExistingServer: false,
    timeout: 60_000,
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 1320, height: 860 } } },
    { name: "webkit", use: { ...devices["Desktop Safari"], viewport: { width: 1320, height: 860 } } },
  ],
})
