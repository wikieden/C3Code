/**
 * C3Code's desktop app (macOS), an Electron shell as Orca's and T3 Code's are: one window with
 * C3Code's web interface, served by the C3Code server the app starts and stops.
 *
 * On start it reads ~/.c3code/config.json (or $C3CODE_CONFIG), the file `pnpm c3code init`
 * writes. If a server already answers at its port, the app uses it and leaves it running on
 * quit; otherwise it starts one from the user's checkout (src/server.ts) and stops it on quit
 * (Cmd-Q), after the server has stopped its agents. Closing the window keeps the app and the
 * server running, as Mac apps do; clicking the Dock icon opens it again.
 *
 * The window signs in with the server's launch credential, as `pnpm c3code open` does, so no
 * browser is involved. It shows only C3Code's own pages: other links open in the system
 * browser, and every permission request (camera, notifications ...) is refused.
 */
import { app, BrowserWindow, Menu, type MenuItemConstructorOptions, session, shell } from "electron"
import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { isExternalLink, isOwnPage, statusPage } from "./pages.ts"
import {
  baseUrl,
  type DesktopConfig,
  isUp,
  launchUrl,
  logTail,
  readConfig,
  readLoginShell,
  startServer,
  type Started,
  stopServer,
  waitUntilUp,
} from "./server.ts"

app.setName("C3Code")
// The app's own data (window state, cookies, the single-instance lock). $C3CODE_USER_DATA moves it,
// so a test's app neither shares the session of, nor waits on, a C3Code app that is already open.
if (process.env.C3CODE_USER_DATA !== undefined && process.env.C3CODE_USER_DATA !== "")
  app.setPath("userData", resolve(process.env.C3CODE_USER_DATA))

const home = homedir()
const configPath = resolve(process.env.C3CODE_CONFIG ?? join(home, ".c3code", "config.json"))
const logPath = join(dirname(configPath), "logs", "desktop-server.log")

/** The C3Code checkout: written into the packaged app (scripts/package.ts), or this repository. */
const checkoutRoot = () => {
  const file = join(app.getAppPath(), "desktop.json")
  if (existsSync(file)) return (JSON.parse(readFileSync(file, "utf8")) as { root: string }).root
  return resolve(app.getAppPath(), "../..")
}

let window: BrowserWindow | null = null
let config: DesktopConfig | null = null
/** The server this app started, if it started one. */
let server: Started | null = null
let quitting = false
let stopped = false
/** Where starting is: activating the app again neither starts a second server nor shows a stale page. */
let phase: "idle" | "starting" | "ready" | "failed" = "idle"
const STARTING = { title: "正在启动 C3Code", busy: true } as const

const show = (url: string) => {
  if (window === null || window.isDestroyed()) return
  void window.loadURL(url)
}

const showProblem = (title: string, lines: ReadonlyArray<string>, detail?: string) =>
  show(statusPage({ title, lines, ...(detail === undefined ? {} : { detail }) }))

/** Signs the window in with the current launch credential. */
const openInterface = () => {
  if (config === null) return
  const url = launchUrl(config)
  if (url === null) showProblem("C3Code 正在运行，但没有找到登录凭证", [`位置：${config.dataDir}`])
  else show(url)
}

const createWindow = () => {
  window = new BrowserWindow({
    width: 1320,
    height: 880,
    minWidth: 720,
    minHeight: 480,
    title: "C3Code",
    show: false,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
  })
  window.once("ready-to-show", () => window?.show())
  window.on("closed", () => (window = null))
}

/** Every page the app loads goes through these rules. */
const guardContents = () => {
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, answer) => answer(false))
  session.defaultSession.setPermissionCheckHandler(() => false)
  app.on("web-contents-created", (_event, contents) => {
    contents.setWindowOpenHandler(({ url }) => {
      if (isExternalLink(url) && !(config !== null && isOwnPage(url, baseUrl(config)))) void shell.openExternal(url)
      return { action: "deny" }
    })
    contents.on("will-navigate", (event, url) => {
      if (config !== null && isOwnPage(url, baseUrl(config))) return
      event.preventDefault()
      if (isExternalLink(url)) void shell.openExternal(url)
    })
    contents.on("will-attach-webview", (event) => event.preventDefault())
  })
}

const start = async () => {
  phase = "starting"
  const ok = await startOnce()
  phase = ok ? "ready" : "failed"
}

/** True when the interface could be opened. Every other way out shows a page saying why. */
const startOnce = async (): Promise<boolean> => {
  show(statusPage({ ...STARTING, lines: ["正在读取配置……"] }))
  const read = readConfig(configPath)
  if ("problem" in read) {
    showProblem(
      "C3Code 还没有配置",
      [read.problem, "在终端里进入 C3Code 的目录，运行一次下面的命令，然后重新打开这个 app："],
      "corepack pnpm c3code init --repo <你的项目> --claude-model <模型 id> --codex-model <模型 id>",
    )
    return false
  }
  config = read
  if (await isUp(config)) {
    // Started in a terminal: used as it is, and left running when the app quits.
    openInterface()
    return true
  }
  const root = checkoutRoot()
  if (!existsSync(join(root, "apps/server/src/main.ts"))) {
    showProblem("找不到 C3Code 的目录", [`查找的位置：${root}`, "请在 C3Code 的目录里重新生成这个 app。"])
    return false
  }
  show(statusPage({ ...STARTING, lines: ["正在读取登录 shell 的环境……"] }))
  let shellEnv
  try {
    shellEnv = await readLoginShell(root, home)
  } catch (error) {
    showProblem("C3Code 无法启动", [String(error instanceof Error ? error.message : error)])
    return false
  }
  if (shellEnv.node === null) {
    showProblem("找不到 C3Code 用的 Node", [
      `在 ${root} 里运行 corepack pnpm exec node 没有结果。`,
      "请在那里运行一次 corepack pnpm install，然后重新打开这个 app。",
    ])
    return false
  }
  show(statusPage({ ...STARTING, lines: ["正在启动 server……"] }))
  const started = startServer({ root, node: shellEnv.node, env: shellEnv.env, configPath, logPath })
  server = started
  void started.whenExited.then(() => {
    server = null
    phase = "failed"
    if (quitting) return
    const how = started.exited()
    showProblem(
      "C3Code 的 server 已停止",
      [`退出原因：${how?.signal != null ? `信号 ${how.signal}` : `退出码 ${how?.code ?? "未知"}`}`, `日志：${logPath}`],
      logTail(logPath),
    )
  })
  if (await waitUntilUp(config, started)) {
    openInterface()
    return true
  }
  if (started.exited() === null) showProblem("C3Code 没有按时响应", [`日志：${logPath}`], logTail(logPath))
  return false
}

/** A new window: the interface, the starting page, or another try after a failure. */
const reopen = () => {
  if (phase === "ready") openInterface()
  else if (phase === "starting") show(statusPage({ ...STARTING, lines: ["仍在启动……"] }))
  else void start()
}

const menu = () => {
  const template: Array<MenuItemConstructorOptions> = [
    {
      label: "C3Code",
      submenu: [
        { role: "about" },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        { role: "quit" },
      ],
    },
    { role: "editMenu" },
    {
      label: "View",
      submenu: [
        { role: "reload" },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
        ...(app.isPackaged ? [] : [{ role: "toggleDevTools" } as const]),
      ],
    },
    {
      label: "Server",
      submenu: [
        {
          label: "在浏览器中打开",
          click: () => {
            const url = config === null ? null : launchUrl(config)
            if (url !== null) void shell.openExternal(url)
          },
        },
        { label: "重新登录", click: openInterface },
        { label: "显示 server 日志", click: () => void shell.openPath(logPath) },
      ],
    },
    { role: "windowMenu" },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on("second-instance", () => {
    if (window === null) {
      createWindow()
      reopen()
    } else window.focus()
  })
  app.on("before-quit", (event) => {
    if (server === null || stopped) return
    event.preventDefault()
    if (quitting) return
    quitting = true
    show(statusPage({ title: "正在退出 C3Code", lines: ["正在停止 agent 和 server……"], busy: true }))
    void stopServer(server).finally(() => {
      stopped = true
      app.quit()
    })
  })
  // Mac apps keep running with no window; the server keeps running with them.
  app.on("window-all-closed", () => {})
  app.on("activate", () => {
    if (window !== null) return
    createWindow()
    reopen()
  })
  void app.whenReady().then(() => {
    guardContents()
    menu()
    createWindow()
    void start()
  })
}
