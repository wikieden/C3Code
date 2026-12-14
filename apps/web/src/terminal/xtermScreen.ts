/**
 * The terminal's screen, on xterm.js (O2). Loaded only when an agent has a terminal.
 *
 * What a program prints is not trusted. It can draw, and nothing else: links do nothing,
 * the title is ignored, window commands stay off (xterm.js's default), and xterm.js has no
 * clipboard access without an add-on, which is not used.
 */
import { FitAddon } from "@xterm/addon-fit"
import { Terminal, type ITheme } from "@xterm/xterm"
import "@xterm/xterm/css/xterm.css"
import { T } from "../text/zh.ts"
import type { Opened, Screen } from "./feed.ts"
import { cleanPaste } from "./input.ts"
import { restoreModes } from "./modes.ts"

/** How long no output may be lost before the program is asked to draw its screen again. */
const REDRAW_AFTER_MS = 300
/** Ends a cut-off escape sequence and clears the screen, but keeps modes such as bracketed paste. */
const WIPE = "\u0018\u001b[0m\u001b[2J\u001b[3J\u001b[H"

export interface ScreenHandlers {
  readonly type: (data: string) => void
  readonly resize: (cols: number, rows: number) => void
  readonly redraw: (cols: number, rows: number) => void
  /** The user pressed the key that leaves the terminal. */
  readonly leave: () => void
}

/**
 * O3: the screen never answers a program's questions to its terminal (what kind of terminal,
 * where the cursor is, whether a mode is set, which colours): ptyd answers them once, for
 * every window and for none (apps/ptyd/src/screen.ts). Otherwise a terminal open in two
 * windows would get two answers, and an answer could arrive as typing. Each handler returns
 * true, so xterm.js does nothing more with the question.
 */
const silence = (terminal: Terminal) => {
  const parser = terminal.parser
  const csi: ReadonlyArray<Parameters<typeof parser.registerCsiHandler>[0]> = [
    { final: "c" }, // primary device attributes
    { prefix: ">", final: "c" }, // secondary
    { prefix: "=", final: "c" }, // tertiary
    { final: "n" }, // status and cursor position reports
    { prefix: "?", final: "n" },
    { intermediates: "$", final: "p" }, // mode reports
    { prefix: "?", intermediates: "$", final: "p" },
    { prefix: ">", final: "q" }, // terminal name and version
    { prefix: "?", final: "u" }, // keyboard protocol flags
  ]
  for (const id of csi) parser.registerCsiHandler(id, () => true)
  parser.registerDcsHandler({ intermediates: "$", final: "q" }, () => true) // setting reports
  parser.registerDcsHandler({ intermediates: "+", final: "q" }, () => true) // capability reports
  // Colour questions end in "?"; a program setting a colour is left to xterm.js.
  for (const osc of [4, 10, 11, 12]) parser.registerOscHandler(osc, (data) => data.split(";").includes("?"))
}

const theme = (): ITheme => {
  const style = getComputedStyle(document.documentElement)
  const token = (name: string) => style.getPropertyValue(name).trim()
  return {
    background: token("--bg"),
    foreground: token("--text"),
    cursor: token("--text"),
    cursorAccent: token("--bg"),
    selectionBackground: token("--control"),
  }
}

export class XtermScreen implements Screen {
  private readonly terminal: Terminal
  private readonly fitter = new FitAddon()
  private readonly cleanups: Array<() => void> = []
  private readonly handlers: ScreenHandlers
  private redrawTimer: ReturnType<typeof setTimeout> | null = null
  private accepting = false
  /** Old output is drawn at the size it was printed for; after that the size follows the panel. */
  private following = false

  constructor(box: HTMLElement, describedBy: string, handlers: ScreenHandlers) {
    this.handlers = handlers
    Terminal.strings.promptLabel = T.terminal.input
    Terminal.strings.tooMuchOutput = T.terminal.tooMuchOutput
    const terminal = new Terminal({
      screenReaderMode: true,
      minimumContrastRatio: 4.5,
      disableStdin: true,
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
      fontSize: 12.5,
      scrollback: 5000,
      theme: theme(),
      linkHandler: { activate: () => {} },
    })
    this.terminal = terminal
    terminal.loadAddon(this.fitter)
    terminal.attachCustomKeyEventHandler((event) => this.key(event))
    terminal.onData(handlers.type)
    silence(terminal)
    terminal.open(box)
    terminal.textarea?.setAttribute("aria-describedby", describedBy)

    const listen = <K extends keyof HTMLElementEventMap>(
      target: EventTarget,
      name: K | "change",
      f: (event: never) => void,
      capture = false,
    ) => {
      target.addEventListener(name, f as EventListener, capture)
      this.cleanups.push(() => target.removeEventListener(name, f as EventListener, capture))
    }
    listen(
      box,
      "paste",
      (event: ClipboardEvent) => {
        event.preventDefault()
        event.stopPropagation()
        terminal.paste(cleanPaste(event.clipboardData?.getData("text/plain") ?? ""))
      },
      true,
    )
    // With a screen reader's copy of the text, xterm.js lets most keys through to the page.
    listen(box, "keydown", (event: KeyboardEvent) => this.accepting && event.stopPropagation())
    // With the terminal open in two windows, the one in use sets its size.
    listen(box, "focusin", () => this.accepting && handlers.resize(terminal.cols, terminal.rows))
    listen(matchMedia("(prefers-color-scheme: dark)"), "change", () => (terminal.options.theme = theme()))
    const observer = new ResizeObserver(() => this.fit())
    observer.observe(box)
    this.cleanups.push(() => observer.disconnect())
  }

  /** False: xterm.js leaves the key alone, and the page handles it as anywhere else. */
  private key(event: KeyboardEvent): boolean {
    if (!this.accepting) return false
    // xterm.js sends Shift+Tab to the program but lets the browser move focus as well.
    if (event.key === "Tab" && event.type === "keydown") event.preventDefault()
    if (event.key !== "Escape" || !event.shiftKey || event.isComposing) return true
    if (event.type === "keydown") {
      event.preventDefault()
      event.stopPropagation()
      this.handlers.leave()
    }
    return false
  }

  private fit(): void {
    if (!this.following) return
    const { cols, rows } = this.terminal
    this.fitter.fit()
    if (this.accepting && (this.terminal.cols !== cols || this.terminal.rows !== rows)) {
      this.handlers.resize(this.terminal.cols, this.terminal.rows)
    }
  }

  async opened(frame: Opened, again: boolean): Promise<void> {
    if (!again) {
      this.following = false
      this.terminal.reset()
      this.terminal.resize(frame.cols, frame.rows)
    }
    // O3: output that set modes (bracketed paste, the alternate screen) may have been dropped.
    const modes = frame.truncated ? restoreModes(frame.modes) : ""
    await this.print((again && frame.reset ? WIPE : "") + modes + frame.data)
  }

  print(data: string): Promise<void> {
    return new Promise((done) => this.terminal.write(data, done))
  }

  accept(input: boolean): void {
    this.accepting = input
    this.terminal.options.disableStdin = !input
  }

  caughtUp(truncated: boolean): void {
    this.following = true
    this.fitter.fit()
    const { cols, rows } = this.terminal
    this.handlers.resize(cols, rows)
    if (!truncated) return
    if (this.redrawTimer !== null) clearTimeout(this.redrawTimer)
    this.redrawTimer = setTimeout(() => this.handlers.redraw(this.terminal.cols, this.terminal.rows), REDRAW_AFTER_MS)
  }

  focus(): void {
    this.terminal.focus()
  }

  dispose(): void {
    if (this.redrawTimer !== null) clearTimeout(this.redrawTimer)
    for (const f of this.cleanups) f()
    this.terminal.dispose()
  }
}
