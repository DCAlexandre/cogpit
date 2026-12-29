/**
 * Pinned messages (#73) — per-conversation bookmarks the user can jump back to.
 *
 * Pins live in `<userData>/pins.json` keyed by session id, exactly like the
 * other user customisations (rename/pin/favourite): the source conversation
 * file is NEVER touched. Anchors are computed renderer-side (index + content
 * hash); this store only persists and toggles them.
 */
import { join } from 'path'
import { homedir } from 'os'
import { readJson, writeJson } from './jsonFile'

import type { MessagePin } from '../../shared/types'

const MAX_PINS_PER_SESSION = 200
const MAX_EXCERPT = 300

interface PinStore {
  version: 1
  /** sessionId → pins, ordered by message index. */
  sessions: Record<string, MessagePin[]>
}

function storePath(): string {
  if (process.env.COGPIT_PINS_STORE) return process.env.COGPIT_PINS_STORE
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { app } = require('electron') as typeof import('electron')
    return join(app.getPath('userData'), 'pins.json')
  } catch {
    return join(homedir(), '.cogpit', 'pins.json')
  }
}

async function loadStore(): Promise<PinStore> {
  const s = await readJson<Partial<PinStore>>(storePath(), {})
  return { version: 1, sessions: s.sessions ?? {} }
}

export async function listPins(sessionId: string): Promise<MessagePin[]> {
  return (await loadStore()).sessions[sessionId] ?? []
}

/** Adds the pin (clamped), or removes the existing one with the same anchor.
 *  Returns the session's updated list, ordered by message index. */
export async function togglePin(sessionId: string, pin: MessagePin): Promise<MessagePin[]> {
  const s = await loadStore()
  const cur = s.sessions[sessionId] ?? []
  let next: MessagePin[]
  if (cur.some((p) => p.anchor === pin.anchor)) {
    next = cur.filter((p) => p.anchor !== pin.anchor)
  } else {
    const clamped: MessagePin = {
      anchor: String(pin.anchor).slice(0, 64),
      index: Math.max(0, Math.round(pin.index)),
      role: String(pin.role).slice(0, 16),
      excerpt: String(pin.excerpt).slice(0, MAX_EXCERPT),
      pinnedAt: new Date().toISOString()
    }
    next = [...cur, clamped].slice(-MAX_PINS_PER_SESSION).sort((a, b) => a.index - b.index)
  }
  if (next.length === 0) delete s.sessions[sessionId]
  else s.sessions[sessionId] = next
  await writeJson(storePath(), s)
  return next
}
