// O4: loaded with `--import` before a program, writes every path it opens, reads, writes, copies,
// moves or deletes to $C3_TEST_FS_LOG, one per line.
import fs from "node:fs"
import { syncBuiltinESMExports } from "node:module"

const { appendFileSync } = fs
const log = process.env.C3_TEST_FS_LOG
let logging = false
for (const name of Object.keys(fs)) {
  const original = fs[name]
  if (
    typeof original !== "function" ||
    !/^(open|read|write|append|copy|rename|rm|unlink|createRead|createWrite|cp)/.test(name)
  )
    continue
  fs[name] = function (...args) {
    if (!logging) {
      logging = true
      try {
        for (const a of args.slice(0, 2)) if (typeof a === "string" && a.startsWith("/")) appendFileSync(log, `${a}\n`)
      } finally {
        logging = false
      }
    }
    return original.apply(this, args)
  }
}
syncBuiltinESMExports()
