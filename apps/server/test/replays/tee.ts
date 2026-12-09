/**
 * Runs the fake ACP agent and records every line between it and the ACP bridge, both ways,
 * with the time and secrets removed: the ACP half of a replay (record.ts). Only for making
 * replays from simulated agents.
 */
import { spawn } from "node:child_process"
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs"
import { basename, join } from "node:path"
import { createInterface } from "node:readline"
import { redactRaw } from "../../src/app/store/raw.ts"

export const tee = (dir: string, agent: ReadonlyArray<string>) => {
  const agentId = basename(process.cwd())
  const counter = join(dir, `${agentId}.tee-count`)
  const launch = (existsSync(counter) ? Number(readFileSync(counter, "utf8")) : 0) + 1
  writeFileSync(counter, String(launch))
  const out = join(dir, `${agentId}.${launch}.tee.jsonl`)
  const log = (direction: "to" | "from", text: string) =>
    appendFileSync(
      out,
      `${JSON.stringify({ at: new Date().toISOString(), direction, text: redactRaw(text, []).text })}\n`,
    )
  const child = spawn(process.execPath, [...agent], { stdio: ["pipe", "pipe", "inherit"] })
  createInterface({ input: process.stdin })
    .on("line", (line) => {
      log("to", line)
      child.stdin.write(`${line}\n`)
    })
    .on("close", () => child.stdin.end())
  createInterface({ input: child.stdout }).on("line", (line) => {
    log("from", line)
    process.stdout.write(`${line}\n`)
  })
  child.on("exit", (code) => process.exit(code ?? 0))
}
