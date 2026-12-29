/**
 * Message-pin anchors (#73). An anchor is `<index>:<hash>` — the index finds
 * the message in O(1) when the list hasn't moved, the content hash re-locates
 * it after the conversation grew or the transcript was re-read (scan order can
 * shift for scanned stores). Both parts are computed from the RENDERED message
 * list, so the same code works for every connector.
 */
import type { MessagePin, TranscriptMessage } from '@shared/types'

/** djb2 over role + text — tiny, stable, collision-safe enough for one conversation. */
function contentHash(role: string, text: string): string {
  const s = `${role}|${text}`
  let h = 5381
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0
  return (h >>> 0).toString(36)
}

export function messageAnchor(index: number, m: Pick<TranscriptMessage, 'role' | 'text'>): string {
  return `${index}:${contentHash(m.role, m.text)}`
}

export function makePin(index: number, m: Pick<TranscriptMessage, 'role' | 'text'>): MessagePin {
  return {
    anchor: messageAnchor(index, m),
    index,
    role: m.role,
    excerpt: m.text.replace(/\s+/g, ' ').trim().slice(0, 200),
    pinnedAt: new Date().toISOString()
  }
}

/** Where the pinned message lives NOW: the stored index when its hash still
 *  matches, else the first message with the same hash, else -1 (stale pin —
 *  kept listed thanks to the excerpt, just not navigable). */
export function resolvePinIndex(pin: MessagePin, messages: Pick<TranscriptMessage, 'role' | 'text'>[]): number {
  const hash = pin.anchor.split(':')[1]
  const at = messages[pin.index]
  if (at && contentHash(at.role, at.text) === hash) return pin.index
  return messages.findIndex((m) => contentHash(m.role, m.text) === hash)
}
