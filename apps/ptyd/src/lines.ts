/** One JSON message per line on a socket, both directions (O1). */
import type { Socket } from "node:net"
import { PTYD_MAX_LINE } from "@c3code/contracts"

/**
 * Calls `onLine` for each complete line. A line longer than PTYD_MAX_LINE ends the
 * connection rather than growing without bound (resource budget).
 */
export const readLines = (socket: Socket, onLine: (line: string) => void) => {
  let pending = ""
  socket.setEncoding("utf8")
  socket.on("data", (chunk: string) => {
    pending += chunk
    let newline = pending.indexOf("\n")
    while (newline !== -1) {
      const line = pending.slice(0, newline)
      pending = pending.slice(newline + 1)
      if (line.length > 0) onLine(line)
      if (socket.destroyed) return
      newline = pending.indexOf("\n")
    }
    if (pending.length > PTYD_MAX_LINE) socket.destroy(new Error("line too long"))
  })
}

export const writeLine = (socket: Socket, message: unknown) => {
  if (!socket.destroyed) socket.write(`${JSON.stringify(message)}\n`)
}
