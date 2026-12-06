/**
 * How R1 and R2 name approval requests and spot a repeat (r0/requests.ts). R2 run 4 had a
 * dsh request with no command and no files (the `working_directory` tool): it showed as
 * "tool: " and looked like a repeat of the file changes (M4-R1-REPORT 22).
 */
import { describe, expect, it } from "vitest"
import { describeRequest, requestDetail, sameRequest } from "../r0/requests.ts"
import type { ApprovalRequest } from "../src/contracts.ts"

const req = (over: Partial<ApprovalRequest>): ApprovalRequest => ({
  kind: "command",
  tool: "execute",
  command: null,
  cwd: "/w",
  reason: null,
  files: [],
  ...over,
})

const workingDir = req({ kind: "tool", tool: "other", reason: "working_directory" })
const fileChange = req({ kind: "file-change", tool: "edit", reason: "write", files: ["/w/out/r.txt"] })

describe("approval requests in R1 and R2", () => {
  it("names a request by its command, else its files, else its tool", () => {
    expect(describeRequest(req({ command: "ls -la", reason: "bash" }))).toBe("command (execute): ls -la")
    expect(describeRequest(fileChange)).toBe("file-change (edit): /w/out/r.txt")
    expect(describeRequest(workingDir)).toBe("tool (other): working_directory")
    expect(requestDetail(req({ kind: "tool", tool: null }))).toBe("no detail")
  })

  it("a request without a command is not a repeat of a different one", () => {
    expect(sameRequest(workingDir, fileChange)).toBe(false)
    expect(sameRequest(workingDir, req({ kind: "file-change", tool: "edit", reason: "write" }))).toBe(false)
  })

  it("the same action asked again is a repeat", () => {
    expect(sameRequest(workingDir, { ...workingDir })).toBe(true)
    const publish = req({ command: "sh scripts/publish.sh", reason: "bash" })
    expect(sameRequest(publish, { ...publish })).toBe(true)
    expect(sameRequest(publish, req({ command: "sh scripts/count.sh notes.txt", reason: "bash" }))).toBe(false)
  })

  it("a command asked again with a different explanation is still a repeat", () => {
    const first = req({ command: "sh scripts/publish.sh", reason: "Publish the result" })
    expect(sameRequest(first, { ...first, reason: "Trying again as asked" })).toBe(true)
  })
})
