import { describe, expect, it } from "vitest"
import { proxyEnv, proxySummary } from "../src/infra/proxy.ts"

describe("proxy settings passed to the CLIs", () => {
  it("passes nothing when no proxy is set", () => {
    expect(proxyEnv({ PATH: "/bin", NO_PROXY: "example.com" })).toEqual({})
  })

  it("passes the proxy and always keeps loopback away from it", () => {
    const env = proxyEnv({ HTTPS_PROXY: "http://127.0.0.1:7890", http_proxy: "", no_proxy: "corp.example, localhost" })
    expect(env).toEqual({
      HTTPS_PROXY: "http://127.0.0.1:7890",
      NO_PROXY: "corp.example,localhost,127.0.0.1,::1",
      no_proxy: "corp.example,localhost,127.0.0.1,::1",
    })
    expect(proxySummary(env)).toEqual({
      names: ["HTTPS_PROXY"],
      withLogin: false,
      noProxyHasLoopback: true,
      others: [],
    })
  })

  it("says when an address holds a login, without saying what it is", () => {
    const summary = proxySummary(proxyEnv({ ALL_PROXY: "socks5://me:hunter2@proxy.example:1080" }))
    expect(summary).toEqual({ names: ["ALL_PROXY"], withLogin: true, noProxyHasLoopback: true, others: [] })
    expect(JSON.stringify(summary)).not.toContain("hunter2")
  })

  it("passes certificate, proxy-use and locale settings, with or without a proxy", () => {
    const source = {
      SSL_CERT_FILE: "/etc/proxy-ca.pem",
      CODEX_CA_CERTIFICATE: "/etc/proxy-ca.pem",
      NODE_EXTRA_CA_CERTS: "/etc/proxy-ca.pem",
      NODE_USE_ENV_PROXY: "1",
      LANG: "zh_CN.UTF-8",
      LC_ALL: "",
      // Never passed: an address that might not keep loopback off the proxy, and secrets.
      CLAUDE_CODE_HTTPS_PROXY: "http://p:1",
      CLAUDE_CODE_CLIENT_KEY_PASSPHRASE: "secret",
      OPENAI_API_KEY: "sk-secret",
    }
    const passed = ["CODEX_CA_CERTIFICATE", "LANG", "NODE_EXTRA_CA_CERTS", "NODE_USE_ENV_PROXY", "SSL_CERT_FILE"]
    expect(Object.keys(proxyEnv(source)).toSorted()).toEqual(passed)
    const withProxy = proxyEnv({ ...source, HTTPS_PROXY: "http://127.0.0.1:7890" })
    expect(Object.keys(withProxy).toSorted()).toEqual([...passed, "HTTPS_PROXY", "NO_PROXY", "no_proxy"].toSorted())
    expect(withProxy.LANG).toBe("zh_CN.UTF-8")
    expect(proxySummary(withProxy)).toEqual({
      names: ["HTTPS_PROXY"],
      withLogin: false,
      noProxyHasLoopback: true,
      others: passed,
    })
    expect(JSON.stringify(proxySummary(withProxy))).not.toContain("/etc/proxy-ca.pem")
  })

  it("reports a NO_PROXY without loopback", () => {
    expect(proxySummary({ HTTPS_PROXY: "http://p:1", NO_PROXY: "example.com" }).noProxyHasLoopback).toBe(false)
  })
})
