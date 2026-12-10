/**
 * Makes xterm.js 6 work under this page's Content-Security-Policy without loosening it (O2).
 *
 * The policy is `style-src 'self'` (apps/server/src/transport/web.ts). xterm.js fills three
 * `<style>` elements with text and sets 24-bit colours with `setAttribute("style", …)`; the
 * browser blocks all four (xterm.js issue 4445, open). Its `documentOverride` option does not
 * reach every one of them. So the build replaces exactly those four calls with the helpers in
 * src/terminal/xtermStyles.ts.
 *
 * The counts are checked: if a new xterm.js has more, fewer or different calls, the build
 * stops instead of shipping a terminal without colours. e2e-server/terminal.spec.ts checks the
 * result in both browsers under the real policy.
 */
import type { Plugin } from "vite"

const FILE = /@xterm\/xterm\/lib\/xterm\.mjs$/
const STYLE_ELEMENT = /this\._document\.createElement\("style"\)|\b\w+\.mainDocument\.createElement\("style"\)/g
const ADD_STYLE =
  /_addStyle\((\w+),(\w+)\)\{\1\.setAttribute\("style",`\$\{\1\.getAttribute\("style"\)\|\|""\}\$\{\2\};`\)\}/g

export const rewriteXterm = (code: string): string => {
  const count = (pattern: RegExp) => [...code.matchAll(pattern)].length
  const found = {
    styleElements: count(STYLE_ELEMENT),
    allStyleElements: count(/createElement\("style"\)/g),
    addStyle: count(ADD_STYLE),
    allStyleAttributes: count(/setAttribute\("style"/g),
  }
  if (
    found.styleElements !== 3 ||
    found.allStyleElements !== 3 ||
    found.addStyle !== 1 ||
    found.allStyleAttributes !== 1
  ) {
    throw new Error(`xterm.js changed how it sets styles; review build/xtermCsp.ts: ${JSON.stringify(found)}`)
  }
  return `import { addStyle as c3AddStyle, styleElement as c3StyleElement } from "/src/terminal/xtermStyles.ts";\n${code
    .replace(STYLE_ELEMENT, "c3StyleElement()")
    .replace(ADD_STYLE, "_addStyle($1,$2){c3AddStyle($1,$2)}")}`
}

export const xtermCsp = (): Plugin => ({
  name: "c3code:xterm-csp",
  // Not pre-bundled in development, so `pnpm dev` and the tests run the same code.
  config: () => ({ optimizeDeps: { exclude: ["@xterm/xterm"] } }),
  transform: {
    filter: { id: FILE },
    handler: (code) => ({ code: rewriteXterm(code), map: null }),
  },
})
