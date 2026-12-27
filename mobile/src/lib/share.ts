/**
 * Android share target ("Partager vers Cogpit"): other apps send text or a file
 * via ACTION_SEND; the send-intent plugin surfaces it here. The share launches
 * SendIntentActivity — a full copy of this web app — so the user picks a
 * conversation and keeps chatting right there. Dismissing the flow calls
 * `finishShareIntent()`, which returns to the sharing app.
 *
 * Same lazy-import + swallow pattern as the other native helpers: inert on the
 * web build.
 */
import { Capacitor } from '@capacitor/core'
import type { Attachment } from '../protocol/messages'

export interface SharedPayload {
  text?: string
  attachment?: Attachment
}

// Mirrors the chat composer's attachment cap (the bridge enforces it too).
const MAX_SHARE_BYTES = 20 * 1024 * 1024

/** The plugin URI-encodes every field; web URLs may arrive already plain. */
function safeDecode(v: string): string {
  try {
    return decodeURIComponent(v)
  } catch {
    return v
  }
}

/** True once a payload was handed to the app, so a resume of the share
 *  activity doesn't re-trigger the same intent (plugin-documented quirk). */
let handled = false

async function readIntent(): Promise<SharedPayload | null> {
  const { SendIntent } = await import('send-intent')
  let intent
  try {
    intent = await SendIntent.checkSendIntentReceived()
  } catch {
    return null // no pending share
  }
  if (!intent || (!intent.url && !intent.title)) return null
  const type = intent.type ? safeDecode(intent.type) : ''
  const url = intent.url ? safeDecode(intent.url) : ''
  const title = intent.title ? safeDecode(intent.title) : ''

  // A shared FILE (image, pdf, video…): `url` is a content:// URI readable
  // through the Filesystem plugin. Web links come typed text/plain instead.
  if (url && type && !type.startsWith('text/')) {
    try {
      const { Filesystem } = await import('@capacitor/filesystem')
      const f = await Filesystem.readFile({ path: url })
      const dataB64 = typeof f.data === 'string' ? f.data : ''
      if (!dataB64 || dataB64.length * 0.75 > MAX_SHARE_BYTES) return null
      return { attachment: { name: title || 'shared', mime: type, dataB64 } }
    } catch {
      return null
    }
  }
  // Shared TEXT or link: the text itself rides `url` (EXTRA_TEXT), an optional
  // subject rides `title`. Join both when they differ (e.g. page title + URL).
  const parts = [title, url].filter(Boolean)
  const text = [...new Set(parts)].join('\n')
  return text ? { text } : null
}

/**
 * Register the share-intent listener: fires `cb` for the intent that launched
 * this instance (cold start) and for any later one (warm event). Returns a
 * cleanup function.
 */
export function onShareIntent(cb: (p: SharedPayload) => void): () => void {
  if (!Capacitor.isNativePlatform()) return () => {}
  let disposed = false
  const check = (): void => {
    void (async () => {
      if (handled || disposed) return
      const payload = await readIntent().catch(() => null)
      if (payload && !handled && !disposed) {
        handled = true
        cb(payload)
      }
    })()
  }
  window.addEventListener('sendIntentReceived', check)
  check() // cold start: the event fired before any listener existed
  return () => {
    disposed = true
    window.removeEventListener('sendIntentReceived', check)
  }
}

/** Close the share flow (returns the user to the app they shared from). */
export async function finishShareIntent(): Promise<void> {
  if (!Capacitor.isNativePlatform()) return
  try {
    const { SendIntent } = await import('send-intent')
    SendIntent.finish()
  } catch {
    /* best-effort */
  }
}
