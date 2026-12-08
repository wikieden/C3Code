import { defineConfig } from "tsdown"

/** The Electron main process, as one ES module. Electron itself is provided by the app. */
export default defineConfig({
  entry: ["src/main.ts"],
  format: "esm",
  platform: "node",
  outDir: "dist",
  target: "node22",
  deps: { neverBundle: ["electron"] },
  clean: true,
})
