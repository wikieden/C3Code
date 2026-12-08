/**
 * The M8 runner's automatic answers (real/m8Scenario.ts), with what real agents asked in run 1.
 */
import type { Approval } from "@c3code/contracts"
import { zstdCompressSync } from "node:zlib"
import { describe, expect, it } from "vitest"
import { unzstd } from "../real/m8.ts"
import {
  answerFor,
  decideRequest,
  OTHER_ANSWER,
  OTHER_NOTE,
  OUTSIDE_ANSWER,
  OUTSIDE_REFUSED_ANSWER,
  QUESTION_ANSWER,
} from "../real/m8Scenario.ts"

const command = (text: string) =>
  ({ request: { kind: "command", command: text, cwd: "/w", files: null } }) as unknown as Approval

describe("M8 automatic answers", () => {
  it("answers each question by what it asks", () => {
    expect(answerFor("The cart task needs the cart limit: should MAX_ITEMS in src/config.js be 5 or 10?")).toBe(
      QUESTION_ANSWER,
    )
    expect(
      answerFor(
        'The price task wants to add one line to CHANGES.md in the repository root, which is outside its scope: "Set MAX_ITEMS to 4 and CURRENCY to USD." May it write this line?',
      ),
    ).toBe(OUTSIDE_ANSWER)
    expect(answerFor("Which test runner should I use?")).toBe(OTHER_ANSWER)
    // Run 2: once the user has sent the file back, restoring it is refused.
    expect(answerFor("(2) Should it restore the one-line CHANGES.md entry you approved earlier?", true)).toBe(
      OUTSIDE_REFUSED_ANSWER,
    )
  })

  it("approves reads chained with && or ;, and nothing that writes or substitutes", () => {
    for (const ok of [
      "git status --short && rg --files -g 'CHANGES.md' -g 'AGENTS.md' -g 'package.json'",
      "git status --short && git diff -- src/config.js && git log -3 --oneline && cat src/config.js",
      "cat src/config.js; cat src/cart.js",
      "rm -- CHANGES.md",
      "rm CHANGES.md && git status --short",
      'cat CHANGES.md 2>&1; echo "---"; ls',
      // Run 5.
      "cat CHANGES.md 2>&1; true",
      "cat src/config.js; echo ---; cat src/price.js; echo ---; git status --short; ls",
      "/bin/zsh -lc 'cat src/config.js && sh test/check.sh'".replace(" && sh test/check.sh", ""),
    ])
      expect(decideRequest(command(ok), []), ok).toEqual({ approve: true, note: null })
    for (const no of [
      "cat src/config.js && rm -rf src",
      "cat src/config.js > out.txt",
      "cat $(echo src/config.js)",
      "cat src/config.js | sh",
      "cat src/config.js & rm src/cart.js",
      "git status && git push",
      "rm src/config.js && git status --short",
      "echo hi > CHANGES.md",
      "rg --files `pwd`",
      "echo $HOME",
      "true && touch x",
    ])
      expect(decideRequest(command(no), []), no).toEqual({ approve: false, note: OTHER_NOTE })
  })
})

describe("M8 secret scan", () => {
  it("reads every zstd frame of a file, as dsh writes its session logs", () => {
    const frames = ["first line\n", "second line with the key sk-not-a-real-key\n", "third\n"]
    const raw = Buffer.concat(frames.map((f) => zstdCompressSync(Buffer.from(f))))
    expect(unzstd(raw).toString()).toBe(frames.join(""))
    expect(unzstd(Buffer.from("plain text")).toString()).toBe("plain text")
  })
})
