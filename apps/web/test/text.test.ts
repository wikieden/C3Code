import { readFileSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { FORBIDDEN } from "../src/text/forbidden.ts"

const files = (dir: string): Array<string> =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? files(path) : [path]
  })

const source = files(new URL("../src", import.meta.url).pathname).filter((f) => !f.endsWith("forbidden.ts"))

describe("C3Code's own words (M7 plan 2.6, criterion 6)", () => {
  it("never use the forbidden phrases anywhere in the interface code", () => {
    const hits = source.flatMap((file) => {
      const text = readFileSync(file, "utf8")
      return FORBIDDEN.filter((phrase) => text.includes(phrase)).map((phrase) => `${file}: ${phrase}`)
    })
    expect(hits).toEqual([])
  })

  it("keep the 4.3.1 sentence and the unverified label", async () => {
    const { NO_PROCESS_NOTE, T } = await import("../src/text/zh.ts")
    expect(NO_PROCESS_NOTE).toBe("没有找到仍在运行的进程。少数离开 agent 的系统程序可能找不到。")
    expect(T.stream.unverified).toBe("未验证")
  })
})

describe("provider names (M7 plan 2.2, criterion 8)", () => {
  it("appear only in the display-name table", () => {
    const names = ["claude", "codex", "dsh", "sim-a", "sim-b"]
    const hits = source
      .filter((f) => !f.endsWith(join("text", "zh.ts")))
      .flatMap((file) => {
        const text = readFileSync(file, "utf8")
        return names.filter((n) => new RegExp(`["'\`]${n}["'\`]`).test(text)).map((n) => `${file}: ${n}`)
      })
    expect(hits).toEqual([])
  })

  it("the interface never uses React's raw HTML injection", () => {
    const hits = source.filter((f) => readFileSync(f, "utf8").includes("dangerouslySetInnerHTML"))
    expect(hits).toEqual([])
  })
})
