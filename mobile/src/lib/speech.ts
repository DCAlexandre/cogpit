/**
 * Voice dictation for the composer, with two backends and a graceful fallback:
 *
 *  - Native (Capacitor): the `@capacitor-community/speech-recognition` plugin,
 *    reached by NAME via `registerPlugin('SpeechRecognition')` from
 *    `@capacitor/core`. That means the web bundle needs NO extra npm dependency —
 *    the proxy only bridges to the native implementation when it's installed +
 *    synced (`pnpm --filter cogpit-mobile add @capacitor-community/speech-recognition`
 *    then `cap sync`, plus RECORD_AUDIO in the manifest). Absent → rejects, we
 *    fall through.
 *  - Web (browser / supporting WebView): the Web Speech API
 *    (`webkitSpeechRecognition`). Works in Chrome and the bridge-served web app.
 *
 * Neither available → `onError('unsupported')` and the mic button stays inert.
 */
import { Capacitor, registerPlugin } from '@capacitor/core'

/* eslint-disable @typescript-eslint/no-explicit-any */

export type SpeechErr = 'denied' | 'unsupported' | 'error'

export interface Dictation {
  /** Stop listening; resolves the transcript via onFinal/onEnd. */
  stop(): void
}

interface StartOpts {
  lang: string
  onPartial: (text: string) => void
  onFinal: (text: string) => void
  onEnd: () => void
  onError: (code: SpeechErr) => void
}

/** Minimal shape of the community plugin, called by name through registerPlugin. */
interface SpeechPlugin {
  available(): Promise<{ available: boolean }>
  start(opts: { language?: string; partialResults?: boolean; popup?: boolean; maxResults?: number }): Promise<{
    matches?: string[]
  }>
  stop(): Promise<void>
  requestPermissions?(): Promise<{ speechRecognition?: string }>
  addListener(
    event: 'partialResults' | 'listeningState',
    cb: (data: any) => void
  ): Promise<{ remove: () => void }>
  removeAllListeners(): Promise<void>
}

/** Best-effort "is a voice backend plausibly available" (for showing the button). */
export function voiceSupported(): boolean {
  if (Capacitor.isNativePlatform()) return true // the native plugin may be present
  return typeof (window as any).webkitSpeechRecognition !== 'undefined' || typeof (window as any).SpeechRecognition !== 'undefined'
}

async function startNative(opts: StartOpts): Promise<Dictation> {
  const SR = registerPlugin<SpeechPlugin>('SpeechRecognition')
  // Throws "not implemented" when the native plugin isn't installed → caller falls back.
  const perm = await SR.requestPermissions?.()
  if (perm && perm.speechRecognition && perm.speechRecognition !== 'granted') {
    const e = new Error('denied') as Error & { code?: SpeechErr }
    e.code = 'denied'
    throw e
  }
  const avail = await SR.available()
  if (!avail?.available) throw new Error('unsupported')

  let last = ''
  let done = false
  let stopping = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const finish = (): void => {
    if (done) return
    done = true
    if (timer) clearTimeout(timer)
    partial.remove()
    state.remove()
    opts.onFinal(last.trim())
    opts.onEnd()
  }
  // The recognizer's final (most complete) hypothesis lands AFTER stop() /
  // 'stopped', so finalizing on a fixed short delay clipped the end of the
  // sentence. Debounce instead: every late result pushes the deadline out.
  const scheduleFinish = (ms: number): void => {
    if (done) return
    if (timer) clearTimeout(timer)
    timer = setTimeout(finish, ms)
  }
  const partial = await SR.addListener('partialResults', (d: { matches?: string[] }) => {
    const m = d?.matches?.[0]
    if (typeof m === 'string') {
      last = m
      opts.onPartial(last.trim())
      if (stopping) scheduleFinish(500)
    }
  })
  const state = await SR.addListener('listeningState', (d: { status?: string }) => {
    if (d?.status === 'stopped') scheduleFinish(450)
  })
  await SR.start({ language: opts.lang, partialResults: true, popup: false })
  return {
    stop: () => {
      stopping = true
      void SR.stop().catch(() => {})
      // Upper bound in case no further event ever arrives.
      scheduleFinish(1500)
    }
  }
}

function startWeb(opts: StartOpts): Dictation {
  const Ctor: any = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition
  if (!Ctor) {
    opts.onError('unsupported')
    opts.onEnd()
    return { stop: () => {} }
  }
  const rec = new Ctor()
  rec.lang = opts.lang
  rec.interimResults = true
  // Keep listening across mid-sentence pauses — a pause used to end the
  // dictation and drop whatever followed. The user stops via the mic button.
  rec.continuous = true
  let finalText = ''
  let done = false
  rec.onresult = (e: any): void => {
    let interim = ''
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i]
      if (r.isFinal) finalText += r[0].transcript
      else interim += r[0].transcript
    }
    opts.onPartial((finalText + interim).trim())
  }
  rec.onerror = (e: any): void => {
    const err = e?.error
    if (err === 'not-allowed' || err === 'service-not-allowed') opts.onError('denied')
    else if (err !== 'no-speech' && err !== 'aborted') opts.onError('error')
  }
  rec.onend = (): void => {
    if (done) return
    done = true
    opts.onFinal(finalText.trim())
    opts.onEnd()
  }
  try {
    rec.start()
  } catch {
    opts.onError('error')
    opts.onEnd()
  }
  return { stop: () => { try { rec.stop() } catch { /* ignore */ } } }
}

/** Begin dictation. Tries the native plugin first on a device, else the Web
 *  Speech API. The returned handle stops it; results arrive via the callbacks. */
export async function startDictation(opts: StartOpts): Promise<Dictation> {
  if (Capacitor.isNativePlatform()) {
    try {
      return await startNative(opts)
    } catch (e) {
      const code = (e as { code?: SpeechErr })?.code
      if (code === 'denied') {
        opts.onError('denied')
        opts.onEnd()
        return { stop: () => {} }
      }
      // Plugin absent / unsupported → try the WebView's Web Speech API.
    }
  }
  return startWeb(opts)
}
