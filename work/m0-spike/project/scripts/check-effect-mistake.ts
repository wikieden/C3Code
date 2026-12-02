/**
 * M0 check 2: plain tsc must accept checks/effect-mistake, and effect-tsgo must
 * reject it with an Effect diagnostic. Exits non-zero if either side is wrong.
 */
import { spawnSync } from "node:child_process"

const run = (bin: string) => {
  const r = spawnSync(
    bin,
    ["tsc", "-p", "packages/contracts/checks/effect-mistake/tsconfig.json"].slice(bin === "tsc" ? 1 : 0),
    {
      encoding: "utf8",
      shell: false,
      env: process.env,
    },
  )
  return { status: r.status, out: `${r.stdout}${r.stderr}`.trim() }
}

const plain = run("tsc")
const effect = run("effect-tsgo")
const ok = plain.status === 0 && effect.status !== 0 && effect.out.includes("floatingEffect")

// GitHub marks unindented TypeScript errors as failures, even when the job passes.
// Indent the expected error, but leave unexpected output unchanged so it is still marked.
const show = (out: string) => (ok ? out.replace(/^/gm, "  ") : out)
console.log(`plain tsc: exit ${plain.status}${plain.out ? `\n${show(plain.out)}` : ""}`)
console.log(`effect-tsgo tsc: exit ${effect.status}\n${show(effect.out)}`)

console.log(ok ? "PASS: only effect-tsgo caught the deliberate Effect mistake" : "FAIL")
process.exit(ok ? 0 : 1)
