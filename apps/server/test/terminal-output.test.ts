/** The first output of a terminal, printed between opening it and attaching to it. */
import { describe, expect, it } from "vitest"
import type { TerminalInfo } from "@c3code/contracts"
import { StatusScanner } from "../src/app/programStatus.ts"
import { watchedOutput } from "../src/runtime/terminal/output.ts"

const terminal = { terminalId: "l1" } as TerminalInfo
const report = (state: string) => `\x1b]7501;state=${state}\x07`

describe("the output a server watches", () => {
  it("has what was printed before attaching, then what came meanwhile, in order", async () => {
    const scanner = new StatusScanner()
    const states: Array<string | undefined> = []
    const output = watchedOutput((id, data) => {
      expect(id).toBe("l1")
      states.push(scanner.read(data)?.state)
    })
    const attached = output.attach(
      {
        attach: async (_id, from) => {
          expect(from).toBe(0)
          // ptyd's answer and the next output can come in one read of the socket.
          output.live("l1", report("idle"))
          return { terminal, start: 0, data: report("working"), truncated: false }
        },
      },
      "l1",
      0,
    )
    expect(await attached).toBe(terminal)
    output.live("l1", report("working"))
    expect(states).toEqual(["working", "idle", "working"])
  })

  it("goes on after an attach that failed", async () => {
    const seen: Array<string> = []
    const output = watchedOutput((_, data) => void seen.push(data))
    await expect(output.attach({ attach: () => Promise.reject(new Error("gone")) }, "l1", 0)).rejects.toThrow("gone")
    output.live("l1", "later")
    expect(seen).toEqual(["later"])
  })
})
