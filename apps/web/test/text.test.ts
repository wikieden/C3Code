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

describe("a direct task's words (v0.1.2)", () => {
  it("say every reason a save can have in Chinese", async () => {
    const { SAVE_BRANCH_REASON, SAVE_REASON } = await import("@c3code/contracts")
    const { T } = await import("../src/text/zh.ts")
    const all = [...Object.values(SAVE_REASON), ...Object.values(SAVE_BRANCH_REASON).map((of) => of("feat/a"))]
    for (const reason of all) expect(T.save.reason(reason, "feat/a")).toMatch(/[\u4e00-\u9fff]/)
    expect(new Set(all.map((r) => T.save.reason(r, "feat/a"))).size).toBe(all.length)
    // Words C3Code does not know are shown as they are.
    expect(T.save.reason("disk full", "feat/a")).toBe("disk full")
  })

  it("replace the team's words, and leave a team's as they were", async () => {
    const { T, wordsOf } = await import("../src/text/zh.ts")
    expect(wordsOf(null)).toBe(T)
    expect(wordsOf({})).toBe(T)
    const direct = wordsOf({ mode: "direct" })
    expect(direct.stopTeam).toBe("停止任务")
    expect(direct.notice["no-resume"]("X")).not.toContain("团队")
    expect(direct.notice["terminal-workers"]("X", undefined)).not.toContain("团队")
    expect(direct.tray.approve).toBe(T.tray.approve)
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
