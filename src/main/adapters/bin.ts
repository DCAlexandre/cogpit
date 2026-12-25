/**
 * "Is this CLI on PATH?" — shared by the adapters' `canLaunch()`.
 *
 * Results are cached per command (PATH doesn't change under a running app).
 * `COGPIT_BIN_<CMD>=0|1` forces an answer, which keeps tests deterministic on
 * machines/CI where the real binaries may or may not exist.
 */
import { existsSync } from 'fs'
import { delimiter, join } from 'path'

const cache = new Map<string, boolean>()

export function binOnPath(cmd: string): boolean {
  const forced = process.env[`COGPIT_BIN_${cmd.toUpperCase()}`]
  if (forced === '0') return false
  if (forced === '1') return true
  const hit = cache.get(cmd)
  if (hit !== undefined) return hit
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.ps1', ''] : ['']
  const found = (process.env.PATH ?? '')
    .split(delimiter)
    .filter(Boolean)
    .some((dir) => exts.some((ext) => existsSync(join(dir, `${cmd}${ext}`))))
  cache.set(cmd, found)
  return found
}
