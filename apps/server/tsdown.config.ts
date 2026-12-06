import { defineConfig } from "tsdown"

export default defineConfig({
  entry: ["src/main.ts"],
  platform: "node",
  target: "node24",
  format: "esm",
  outDir: "dist",
  // Bundle the workspace contracts; keep npm packages as runtime dependencies.
  deps: { alwaysBundle: ["@c3code/contracts"] },
})
