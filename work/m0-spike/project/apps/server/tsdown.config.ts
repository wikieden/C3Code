import { defineConfig } from "tsdown"
import { assertNode } from "../../scripts/assert-node.ts"

assertNode("tsdown")

export default defineConfig({
  entry: ["src/main.ts"],
  platform: "node",
  target: "node24",
  format: "esm",
  outDir: "dist",
  // Bundle the workspace contracts; keep npm packages as runtime dependencies.
  deps: { alwaysBundle: ["@m0/contracts"] },
})
