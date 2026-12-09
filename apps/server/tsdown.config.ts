import { defineConfig } from "tsdown"

export default defineConfig({
  entry: ["src/main.ts"],
  platform: "node",
  target: "node24",
  format: "esm",
  outDir: "dist",
  // Bundle the workspace packages; keep npm packages as runtime dependencies.
  deps: { alwaysBundle: ["@c3code/contracts", "@c3code/core"] },
})
