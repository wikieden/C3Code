/**
 * The application's TerminalHost (app/ports.ts), served by ptyd (apps/ptyd, O1). The
 * server never stops or replaces a ptyd: it may hold terminals of agents still at work.
 */
import { join } from "node:path"
import * as Layer from "effect/Layer"
import { ensurePtyd, findPtyd } from "@c3code/ptyd/client"
import { TerminalHost } from "../../app/ports.ts"

/** A Unix socket path longer than this cannot be bound on macOS (104 bytes, with room to spare). */
export const MAX_SOCKET_PATH = 100

export interface TerminalHostOptions {
  readonly socket: string
}

/** The socket inside the server's data folder, unless the config names one. */
export const defaultPtydSocket = (dataDir: string) => join(dataDir, "ptyd", "ptyd.sock")

export const terminalHost = (options: TerminalHostOptions) => {
  const tooLong = Buffer.byteLength(options.socket) > MAX_SOCKET_PATH
  return Layer.succeed(TerminalHost, {
    connect: async () => {
      if (tooLong) {
        throw new Error(
          `ptyd's socket path is ${Buffer.byteLength(options.socket)} bytes, over ${MAX_SOCKET_PATH}: set ptydSocket in the server's config to a shorter path`,
        )
      }
      return (await ensurePtyd({ socket: options.socket })).client
    },
    // No ptyd can be listening on a path that cannot be bound.
    find: async () => (tooLong ? null : await findPtyd(options.socket)),
  })
}
