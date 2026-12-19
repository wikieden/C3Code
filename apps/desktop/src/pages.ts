/**
 * What the window may show, and the app's own status pages. Pure, so it is tested on its own.
 *
 * The window shows C3Code's own interface and nothing else: no other site, no new windows, no
 * permissions (camera, notifications ...). A link to another site opens in the system browser,
 * and only for http and https.
 */

/** True when `url` is C3Code's own interface, at the server the app uses. */
export const isOwnPage = (url: string, base: string) => {
  try {
    return new URL(url).origin === new URL(base).origin
  } catch {
    return false
  }
}

/** True when `url` may be handed to the system browser. */
export const isExternalLink = (url: string) => {
  try {
    const { protocol } = new URL(url)
    return protocol === "https:" || protocol === "http:"
  } catch {
    return false
  }
}

const escape = (text: string) =>
  text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c)

export interface StatusPage {
  readonly title: string
  readonly lines: ReadonlyArray<string>
  /** Shown as a block of text, such as a command or the end of the server's log. */
  readonly detail?: string
  readonly busy?: boolean
}

/** A small page in the app's own colours, as a data: URL. No script runs in it. */
export const statusPage = (page: StatusPage) => {
  const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>C3Code</title>
<style>
  :root { color-scheme: light dark; font: 14px/1.6 -apple-system, "PingFang SC", system-ui, sans-serif; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: Canvas; color: CanvasText; }
  main { max-width: 640px; padding: 32px; }
  h1 { font-size: 18px; margin: 0 0 12px; }
  p { margin: 6px 0; }
  pre { margin-top: 16px; padding: 12px; border-radius: 6px; background: color-mix(in srgb, CanvasText 8%, Canvas);
        white-space: pre-wrap; word-break: break-word; font: 12px/1.45 ui-monospace, Menlo, monospace; max-height: 50vh; overflow: auto; }
  .busy::after { content: ""; display: inline-block; width: 10px; height: 10px; margin-left: 8px; border-radius: 50%;
                 border: 2px solid currentColor; border-right-color: transparent; animation: spin 0.8s linear infinite; }
  @keyframes spin { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) { .busy::after { animation: none; } }
</style></head>
<body><main role="status">
<h1${page.busy === true ? ' class="busy"' : ""}>${escape(page.title)}</h1>
${page.lines.map((line) => `<p>${escape(line)}</p>`).join("\n")}
${page.detail === undefined || page.detail === "" ? "" : `<pre>${escape(page.detail)}</pre>`}
</main></body></html>`
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`
}

/** O7: what the app asks before it quits while agents run. `null`: how many is not known. */
export const quitQuestion = (agents: { readonly chat: number; readonly terminal: number } | null) => {
  const parts =
    agents === null
      ? []
      : [
          ...(agents.chat > 0 ? [`${agents.chat} 个在对话里`] : []),
          ...(agents.terminal > 0 ? [`${agents.terminal} 个在终端里`] : []),
        ]
  return {
    message:
      agents === null
        ? "C3Code 的 server 没有回答，可能还有 agent 在运行。退出时怎么办？"
        : `还有 ${agents.chat + agents.terminal} 个 agent 在运行。退出时怎么办？`,
    detail: [
      ...(parts.length === 0 ? [] : [`${parts.join("，")}。`]),
      "让它们继续：C3Code 的 server 留在后台，agent 照常工作，也照常用你的额度；要你批准的事会等你回来。重新打开 C3Code 就能看到它们。",
      "停止它们：没做完的这一轮会中断，已经写好的文件还在。重新打开后，你可以让团队继续。",
    ].join("\n\n"),
    buttons: ["让它们继续", "停止它们", "取消"],
  }
}
/** The places of those buttons. */
export const QUIT = { goOn: 0, stop: 1, cancel: 2 } as const
