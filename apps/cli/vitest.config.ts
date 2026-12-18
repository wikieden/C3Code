import { defineConfig } from "vitest/config"

// Tests run the real command and start real servers, so files run one at a time.
export default defineConfig({ test: { include: ["test/**/*.test.ts"], fileParallelism: false, testTimeout: 30_000 } })
