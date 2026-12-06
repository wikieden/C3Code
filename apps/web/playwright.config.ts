import { defineConfig, devices } from "@playwright/test"

/**
 * End-to-end tests on the simulated backend (the Vite development server). The browsers
 * are Chromium and WebKit (M7 plan, decisions 3 and 8). Tests against a real C3Code server
 * are in test/server.test.ts (data layer) until the server serves the app (M7 step 7).
 */
export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  forbidOnly: true,
  retries: 0,
  workers: 4,
  reporter: [["list"]],
  outputDir: "../../work/m7-e2e/results",
  use: { baseURL: "http://127.0.0.1:5417", trace: "off", locale: "zh-CN" },
  webServer: {
    command: "pnpm exec vite --strictPort",
    url: "http://127.0.0.1:5417",
    reuseExistingServer: false,
    timeout: 60_000,
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 1320, height: 860 } } },
    { name: "webkit", use: { ...devices["Desktop Safari"], viewport: { width: 1320, height: 860 } } },
  ],
})
