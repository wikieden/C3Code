/**
 * After `vite build`: the shipped files hold no simulated world, no scene picker and no
 * phrase C3Code must never say (M7 plan 2.6, 5).
 */
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { FORBIDDEN } from "../src/text/forbidden.ts"

const DIST = new URL("../dist/", import.meta.url).pathname
const BANNED = ["c3mock", "模拟场景", "MockWorld", "login-limit", "pnpm test -- test/auth/login.test.ts", ...FORBIDDEN]

const files = (dir: string): Array<string> =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? files(path) : [path]
  })

const found = files(DIST).flatMap((path) => {
  const text = readFileSync(path, "utf8")
  return BANNED.filter((word) => text.includes(word)).map((word) => `${path.slice(DIST.length)}: ${word}`)
})

if (found.length > 0) {
  console.error(`dist holds what only development may hold:\n${found.join("\n")}`)
  process.exit(1)
}
console.log(`dist: ${files(DIST).length} files, nothing from the simulated world`)
