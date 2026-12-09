import { defineConfig } from "vitest/config"

// Tests start real ptyd processes and terminals, so files run one at a time.
export default defineConfig({ test: { include: ["test/**/*.test.ts"], fileParallelism: false, testTimeout: 30_000 } })
