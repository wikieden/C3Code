/**
 * A stand-in dsh install for the simulated tests: `<dir>/dsh/package.json` with the tested
 * version and `<dir>/dsh/dist/bin.js`, which runs the fake ACP agent (fixtures/fake-acp.ts).
 * Like dsh with C3Code's plugin, it prints the plugin's "loaded" line on stderr when it is
 * given the ask patch. It is NOT dsh: it shows that C3Code checks and launches dsh as planned.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import {
  ACP_BRIDGE,
  ASK_PLUGIN,
  ASK_PLUGIN_LOADED,
  askPatch,
  DSH_PATCH,
  DSH_TESTED_VERSION,
} from "../src/runtime/providers/dsh.ts"

const FAKE_ACP = resolve(import.meta.dirname, "fixtures/fake-acp.ts")
const PLAYER = resolve(import.meta.dirname, "../src/replay/player.ts")
const TEE = resolve(import.meta.dirname, "replays/tee.ts")

export interface FakeDshOptions {
  readonly mode: string
  readonly log: string
  readonly version?: string
  /** Leave out C3Code's ask patch from the dsh command. */
  readonly withoutAskPatch?: boolean
  /** Leave out the bridge's wait for the plugin's "loaded" line. */
  readonly withoutRequireStderr?: boolean
  /** The install does not print the "loaded" line, as when the plugin fails to load. */
  readonly silentPlugin?: boolean
  /** Record the ACP lines both ways into this folder, for replays (test/replays/record.ts). */
  readonly tee?: string
  /** Play replays from `dir` instead of running the fake agent (src/replay/player.ts). */
  readonly replay?: { readonly dir: string; readonly state: string }
  /** Another program to run the bridge with, for the check that only Node may. */
  readonly command?: string
  /** Arguments for the bridge, such as --report. */
  readonly bridgeArgs?: ReadonlyArray<string>
}

/** Writes the install into `dir` and returns the provider's program. */
export const fakeDsh = (dir: string, options: FakeDshOptions) => {
  const pkg = join(dir, "dsh")
  mkdirSync(join(pkg, "dist"), { recursive: true })
  writeFileSync(
    join(pkg, "package.json"),
    JSON.stringify({ name: "dsh", version: options.version ?? DSH_TESTED_VERSION, type: "module" }),
  )
  const binJs = join(pkg, "dist", "bin.js")
  writeFileSync(
    binJs,
    [
      `import { readFileSync } from "node:fs"`,
      `const patches = process.argv.flatMap((a, i) => (a === "--patch" ? [process.argv[i + 1]] : []))`,
      `const loaded = patches.some((p) => readFileSync(p, "utf8").includes("c3code-ask"))`,
      options.silentPlugin === true
        ? ""
        : `if (loaded) process.stderr.write(${JSON.stringify(`${ASK_PLUGIN_LOADED}\n`)})`,
      ...(options.replay !== undefined
        ? [
            `process.argv = [process.argv[0], ${JSON.stringify(PLAYER)}, "--dir", ${JSON.stringify(options.replay.dir)}, "--state", ${JSON.stringify(options.replay.state)}]`,
            `await import(${JSON.stringify(PLAYER)})`,
          ]
        : options.tee !== undefined
          ? [
              `await import(${JSON.stringify(TEE)}).then((m) => m.tee(${JSON.stringify(options.tee)}, [${JSON.stringify(FAKE_ACP)}, ${JSON.stringify(options.mode)}, ${JSON.stringify(options.log)}]))`,
            ]
          : [
              `process.argv = [process.argv[0], ${JSON.stringify(FAKE_ACP)}, ${JSON.stringify(options.mode)}, ${JSON.stringify(options.log)}]`,
              `await import(${JSON.stringify(FAKE_ACP)})`,
            ]),
      "",
    ].join("\n"),
  )
  const askPatchPath = join(dir, "dsh-ask.patch.yml")
  writeFileSync(askPatchPath, askPatch(ASK_PLUGIN))
  const dshArgs = [
    "--profile",
    "acp",
    "--patch",
    DSH_PATCH,
    ...(options.withoutAskPatch === true ? [] : ["--patch", askPatchPath]),
  ]
  return {
    command: options.command ?? process.execPath,
    args: [
      ACP_BRIDGE,
      "--agent",
      JSON.stringify([process.execPath, binJs, ...dshArgs]),
      // As src/dsh.ts: the key, if the server has one, goes to dsh alone.
      "--secret-env",
      "DEEPSEEK_API_KEY",
      ...(options.withoutRequireStderr === true ? [] : ["--require-stderr", ASK_PLUGIN_LOADED]),
      ...(options.bridgeArgs ?? []),
    ],
  }
}

/** For checks that the plugin file is the one C3Code tested. */
export const askPluginText = () => readFileSync(ASK_PLUGIN, "utf8")
