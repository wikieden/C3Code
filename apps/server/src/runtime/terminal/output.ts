/**
 * The output of the launches this server watches, from ptyd to one reader, in order and
 * without a gap. Attaching returns what the terminal printed since `from`; that part was
 * dropped before, so a status report printed right after the start could be lost. Live
 * output can arrive before the caller sees the answer, so it is held until then.
 */
import type { TerminalConnection } from "../../app/ports.ts"

export const watchedOutput = (read: (launchId: string, data: string) => void) => {
  const held = new Map<string, Array<string>>()
  return {
    live: (launchId: string, data: string): void => {
      const waiting = held.get(launchId)
      if (waiting === undefined) read(launchId, data)
      else waiting.push(data)
    },
    attach: async (to: Pick<TerminalConnection, "attach">, launchId: string, from: number) => {
      const waiting: Array<string> = []
      held.set(launchId, waiting)
      try {
        const { terminal, data } = await to.attach(launchId, from)
        if (data !== "") read(launchId, data)
        return terminal
      } finally {
        held.delete(launchId)
        for (const data of waiting) read(launchId, data)
      }
    },
  }
}
