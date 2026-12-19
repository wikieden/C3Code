/**
 * C3Code's desktop app (macOS), an Electron shell as Orca's and T3 Code's are: one window with
 * C3Code's web interface, served by the C3Code server the app starts and stops.
 *
 * On start it reads ~/.c3code/config.json (or $C3CODE_CONFIG), the file `pnpm c3code init`
 * writes. If a server the user started already answers at its port, the app uses it and leaves
 * it running on quit; otherwise it starts one from the user's checkout (src/server.ts).
 *
 * O7: on quit (Cmd-Q) with agents at work, the app asks whether to stop them or let them go on.
 * Stopped: its server ends, then every terminal and ptyd. Going on: the server stays in the
 * background with all its agents, and the app opened again finds it as its own. With no agent
 * at work everything stops without a question. Closing the window keeps the app and the server
 * running, as Mac apps do; clicking the Dock icon opens it again.
 *
 * This process only shows windows and asks: it never waits for the server or a program in a way
 * that would stop the window from answering.
 *
 * The window signs in with the server's launch credential, as `pnpm c3code open` does, so no
 * browser is involved. It shows only C3Code's own pages: other links open in the system
 * browser, and every permission request (camera, notifications ...) is refused.
 */
import { app, BrowserWindow, dialog, Menu, type MenuItemConstructorOptions, session, shell } from "electron"
import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { isExternalLink, isOwnPage, QUIT, quitQuestion, statusPage } from "./pages.ts"
import {
  baseUrl,
  type DesktopConfig,
  endTerminals,
  findOwnServer,
  isUp,
  launchUrl,
  logTail,
  readConfig,
  readLoginShell,
  removeRecord,
  type RunningAgents,
  runningAgents,
  saveRecord,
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
/** The server this app started, now or before it was last quit; null for one the user started. */
let server: Started | null = null
/** The server was started just now and never answered, so it can have started no agent yet. */
let fresh = false
/** Finding out what runs, asking the user, or stopping. */
let quitting = false
let stopping = false
/** Nothing is left to do before the app ends. */
let done = false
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
  const own = await findOwnServer(configPath)
  if (own !== null) {
    // Left running when the app was last quit. It keeps the config it was started with.
    config = own.config
    show(statusPage({ ...STARTING, lines: ["正在连接仍在后台运行的 server……"] }))
    fresh = false
    return use(own.started, config)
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
  fresh = true
  void saveRecord(configPath, config, started).catch(console.error)
  return use(started, config)
}

/** Opens the interface of the app's own server once it answers, and says so if it ends. */
const use = async (started: Started, at: DesktopConfig): Promise<boolean> => {
  server = started
  void started.whenExited.then(() => {
    phase = "failed"
    if (stopping) return
    const how = started.exited()
    showProblem(
      "C3Code 的 server 已停止",
      [`退出原因：${how?.signal != null ? `信号 ${how.signal}` : `退出码 ${how?.code ?? "未知"}`}`, `日志：${logPath}`],
      logTail(logPath),
    )
  })
  if (await waitUntilUp(at, started)) {
    fresh = false
    openInterface()
    return true
  }
  if (started.exited() === null) showProblem("C3Code 没有按时响应", [`日志：${logPath}`], logTail(logPath))
  return false
}

/** What runs now, or null when the server does not say. */
const agentsNow = async (own: Started, at: DesktopConfig): Promise<RunningAgents | null> => {
  if (own.exited() === null) {
    const agents = await runningAgents(at)
    if (agents !== null || !fresh) return agents
  }
  // No server, or not yet: only terminals from before can be running.
  const terminal = await endTerminals(own, at.ptydSocket, "count")
  return terminal === null ? null : { chat: 0, terminal }
}

const ask = async (options: Electron.MessageBoxOptions) =>
  (await (window === null ? dialog.showMessageBox(options) : dialog.showMessageBox(window, options))).response

/** Before the app ends: the user's choice for agents at work, then stops what is to stop. */
const beforeQuit = async (own: Started, at: DesktopConfig): Promise<"quit" | "stay"> => {
  const agents = await agentsNow(own, at)
  if (agents === null || agents.chat + agents.terminal > 0) {
    // The question belongs to the window, which may be hidden or in the Dock.
    app.show()
    if (window?.isMinimized() === true) window.restore()
    app.focus({ steal: true })
    const options = { type: "question", defaultId: QUIT.goOn, cancelId: QUIT.cancel, noLink: true } as const
    const choice = await ask({ ...options, ...quitQuestion(agents) })
    if (choice === QUIT.goOn) {
      await saveRecord(configPath, at, own)
      return "quit"
    }
    if (choice !== QUIT.stop) return "stay"
  }
  stopping = true
  show(statusPage({ title: "正在退出 C3Code", lines: ["正在停止 agent 和 server……"], busy: true }))
  await stopServer(own)
  const left = await endTerminals(own, at.ptydSocket, "stop")
  removeRecord(configPath)
  if (left !== 0) {
    await ask({
      type: "warning",
      message: "有终端里的程序可能还在运行",
      detail: "C3Code 没能确认它们都已停止。下次打开 C3Code 时可以查看这些 agent，或者在「活动监视器」里找到它们。",
      buttons: ["退出"],
    })
  }
  return "quit"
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
    if (done || server === null || config === null) return
    event.preventDefault()
    if (quitting) return
    quitting = true
    void beforeQuit(server, config)
      .catch((error: unknown) => {
        // Quitting always works, whatever went wrong on the way.
        console.error(error)
        return "quit" as const
      })
      .then((next) => {
        quitting = false
        if (next === "stay") return
        done = true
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
