import { defineConfig } from "vitest/config"

// The real app, one at a time: each test starts Electron and a C3Code server.
export default defineConfig({ test: { include: ["test/**/*.e2e.ts"], fileParallelism: false, testTimeout: 180_000 } })
