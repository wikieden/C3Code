import { defineConfig, devices } from "@playwright/test"

/**
 * M7 steps 8 and 10 in a browser: the built interface (dist/) served by a real C3Code server
 * with simulated agents and a temporary Git repository, opened through the launch link as
 * `pnpm c3code open` opens it. Each test starts its own server (apps/server/test/harness.ts).
 */
export default defineConfig({
  testDir: "e2e-server",
  fullyParallel: true,
  forbidOnly: true,
  retries: 0,
  workers: 2,
  reporter: [["list"]],
  outputDir: "../../work/m7-e2e/server-results",
  use: { trace: "off", locale: "zh-CN" },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 1320, height: 860 } } },
    { name: "webkit", use: { ...devices["Desktop Safari"], viewport: { width: 1320, height: 860 } } },
  ],
})
