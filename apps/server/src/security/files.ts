/**
 * File permissions (M5 plan 2.6): the data directory is 0700 and belongs to this user; the
 * database and credential files are 0600. The server refuses to start when the directory
 * is open to others, rather than fixing it, because something may already have read it.
 */
import { chmodSync, lstatSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"

export class UnsafeDataDir extends Error {}

export const DB_FILE = "c3code.db"
export const LAUNCH_CREDENTIAL_FILE = "launch-credential"

/** Creates the directory (0700) or checks the existing one. Throws `UnsafeDataDir`. */
export const prepareDataDir = (dir: string) => {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const stat = lstatSync(dir)
  if (!stat.isDirectory()) throw new UnsafeDataDir(`${dir} is not a directory`)
  if (process.getuid !== undefined && stat.uid !== process.getuid()) {
    throw new UnsafeDataDir(`${dir} belongs to another user`)
  }
  if ((stat.mode & 0o077) !== 0) {
    throw new UnsafeDataDir(`${dir} can be read by other users (mode ${(stat.mode & 0o777).toString(8)}); use 0700`)
  }
  return { dbPath: join(dir, DB_FILE), launchCredentialPath: join(dir, LAUNCH_CREDENTIAL_FILE) }
}

/** Writes a new file only this user can read, replacing any old one. */
export const writeSecretFile = (path: string, text: string) => {
  rmSync(path, { force: true })
  writeFileSync(path, text, { mode: 0o600, flag: "wx" })
  chmodSync(path, 0o600)
}
