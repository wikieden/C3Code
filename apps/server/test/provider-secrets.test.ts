/**
 * M8 run 6: dsh got no key from the server. Its key is read once and given to dsh alone.
 */
import { describe, expect, it } from "vitest"
import { providerSecrets } from "../src/infra/providerSecrets.ts"
import { agentBaseEnv } from "../src/infra/shellEnv.ts"

const program = { command: "node", args: [] }

describe("provider API keys", () => {
  it("gives dsh DEEPSEEK_API_KEY by default, and nothing to a provider that is not configured", () => {
    const env = { DEEPSEEK_API_KEY: "sk-test-not-real-0000", OPENAI_API_KEY: "other" }
    expect(providerSecrets({ dsh: program, claude: program }, undefined, env)).toEqual({
      secrets: { dsh: "sk-test-not-real-0000" },
      missing: [],
    })
    expect(providerSecrets({ claude: program }, undefined, env)).toEqual({ secrets: {}, missing: [] })
  })

  it("names a variable that is not set, without a value", () => {
    expect(providerSecrets({ dsh: program }, undefined, { DEEPSEEK_API_KEY: "" })).toEqual({
      secrets: {},
      missing: [{ provider: "dsh", name: "DEEPSEEK_API_KEY" }],
    })
  })

  it("uses the variable the config names", () => {
    expect(providerSecrets({ dsh: program }, { dsh: "MY_DSH_KEY" }, { MY_DSH_KEY: "k-123456789" })).toEqual({
      secrets: { dsh: "k-123456789" },
      missing: [],
    })
  })

  it("adds Claude's API key when the config names it, and keeps dsh's default (M8 §6)", () => {
    const env = { ANTHROPIC_API_KEY: "sk-ant-test-not-real-0000", DEEPSEEK_API_KEY: "sk-test-not-real-0000" }
    expect(providerSecrets({ claude: program, dsh: program }, { claude: "ANTHROPIC_API_KEY" }, env)).toEqual({
      secrets: { claude: "sk-ant-test-not-real-0000", dsh: "sk-test-not-real-0000" },
      missing: [],
    })
    expect(providerSecrets({ claude: program }, { claude: "ANTHROPIC_API_KEY" }, {})).toEqual({
      secrets: {},
      missing: [{ provider: "claude", name: "ANTHROPIC_API_KEY" }],
    })
  })

  it("no agent inherits the key from the user's environment", () => {
    const { env, removed } = agentBaseEnv({
      DEEPSEEK_API_KEY: "sk-test-not-real-0000",
      ANTHROPIC_API_KEY: "sk-ant-test-not-real-0000",
      PATH: "/bin",
    })
    expect(env.DEEPSEEK_API_KEY).toBeUndefined()
    expect(env.ANTHROPIC_API_KEY).toBeUndefined()
    expect(removed).toEqual(expect.arrayContaining(["DEEPSEEK_API_KEY", "ANTHROPIC_API_KEY"]))
  })
})
