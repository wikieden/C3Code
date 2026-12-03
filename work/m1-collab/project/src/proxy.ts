/**
 * The user's proxy settings, passed on to the CLIs (chosen by the user on 2026-12-02,
 * after R2 pairing A runs 2 and 3: this computer reached Anthropic only through the
 * shell's proxy, and the CLIs, started without it, were refused).
 *
 * C3Code's MCP server is on loopback, so loopback is always added to NO_PROXY: the
 * CLIs must never send C3Code's traffic, or its credential, to a proxy.
 * Only the names are ever recorded. A proxy address may hold a user name and password.
 */
export const PROXY_NAMES = ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"] as const
const NO_PROXY_NAMES = ["NO_PROXY", "no_proxy"] as const
const LOOPBACK = ["127.0.0.1", "localhost", "::1"]

/**
 * Other proxy-related settings, passed as they are when set (chosen by the user on
 * 2026-12-02, after comparing with T3 Code and Orca, which pass the whole environment).
 * The names were found in the programs themselves: Codex 0.173.0 reads
 * CODEX_CA_CERTIFICATE and SSL_CERT_FILE; Claude Code 2.1.333 reads the rest.
 * - Certificates, which a proxy that inspects TLS needs. Paths, not secrets.
 * - How the proxy variables are used.
 * - The locale.
 * Left out on purpose: Claude Code's own proxy addresses (CLAUDE_CODE_HTTP_PROXY,
 * CLAUDE_CODE_HTTPS_PROXY), since it is not known whether they keep loopback off the
 * proxy; client certificates and their passphrase; and the proxy login helper, which
 * runs a command.
 */
export const PASSED_NAMES = [
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "CODEX_CA_CERTIFICATE",
  "NODE_EXTRA_CA_CERTS",
  "CLAUDE_CODE_CERT_STORE",
  "NODE_USE_ENV_PROXY",
  "CLAUDE_CODE_PROXY_RESOLVES_HOSTS",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
] as const

const present = (source: Readonly<Record<string, string | undefined>>, name: string) => {
  const value = source[name]
  return value !== undefined && value !== "" ? value : undefined
}

const pick = (source: Readonly<Record<string, string | undefined>>, names: ReadonlyArray<string>) =>
  Object.fromEntries(
    names.flatMap((name) => {
      const value = present(source, name)
      return value === undefined ? [] : [[name, value]]
    }),
  )

/**
 * The proxy-related variables set in `source`: the proxy addresses, with loopback added
 * to NO_PROXY, and the settings in PASSED_NAMES. Empty when none is set.
 */
export const proxyEnv = (source: Readonly<Record<string, string | undefined>>): Record<string, string> => {
  const passed = pick(source, PASSED_NAMES)
  const proxies = pick(source, PROXY_NAMES)
  if (Object.keys(proxies).length === 0) return passed
  // One list for both spellings, since programs differ in which one they read.
  const given = NO_PROXY_NAMES.flatMap((name) => (present(source, name) ?? "").split(","))
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "")
  const noProxy = [...new Set([...given, ...LOOPBACK])].join(",")
  return { ...passed, ...proxies, NO_PROXY: noProxy, no_proxy: noProxy }
}

/** What a report may say about the proxy: names, and whether an address holds a login. No values. */
export const proxySummary = (env: Readonly<Record<string, string>>) => ({
  names: Object.keys(env)
    .filter((name) => (PROXY_NAMES as ReadonlyArray<string>).includes(name))
    .toSorted(),
  withLogin: PROXY_NAMES.some((name) => {
    const value = env[name]
    if (value === undefined) return false
    try {
      const url = new URL(value)
      return url.username !== "" || url.password !== ""
    } catch {
      return value.includes("@")
    }
  }),
  noProxyHasLoopback: LOOPBACK.every((host) => (env.NO_PROXY ?? "").split(",").includes(host)),
  others: Object.keys(env)
    .filter((name) => (PASSED_NAMES as ReadonlyArray<string>).includes(name))
    .toSorted(),
})
