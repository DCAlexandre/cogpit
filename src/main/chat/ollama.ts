/**
 * Managed chat engine for the Ollama connector.
 *
 * Cogpit owns the conversation (see `adapters/ollama.ts` for the store): a sent
 * message is appended to the store file, the reply is streamed from the Ollama
 * endpoint (`POST /api/chat`, NDJSON) and flushed into the same file as it
 * grows — the renderer's ChatView re-reads the transcript on each
 * 'sessions:changed', so the answer appears progressively, and the final chunk's
 * eval counters feed the token tally. Same single-writer rule as the Claude
 * driver: one in-flight run per session.
 */
import { BrowserWindow, type WebContents } from 'electron'
import { getSettings } from '../lib/meta'
import { buildProfileSystem } from '../lib/projectProfile'
import { notifyTurnDone } from '../lib/notify'
import type { OllamaModelInfo } from '../../shared/types'
import { createOllamaSession, readOllamaStore, writeOllamaStore, type OllamaStore } from '../adapters/ollama'
import { logger } from '../lib/logger'

type ChatEventBody =
  | { kind: 'busy'; busy: boolean }
  | { kind: 'error'; text: string }

interface Run {
  ac: AbortController
}
const runs = new Map<string, Run>()

/** Base endpoint URL from Settings, normalised (no trailing slash). */
async function endpoint(): Promise<string> {
  const s = await getSettings()
  return (s.ollamaUrl || 'http://localhost:11434').replace(/\/+$/, '')
}

/** Models served by the endpoint (`/api/tags`), with the details the pickers
 *  need to describe them (parameter size, family). Throws when unreachable. */
export async function ollamaModelInfos(): Promise<OllamaModelInfo[]> {
  const res = await fetch(`${await endpoint()}/api/tags`, { signal: AbortSignal.timeout(5000) })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const data = (await res.json()) as {
    models?: { name?: string; size?: number; details?: { parameter_size?: string; family?: string } }[]
  }
  return (data.models ?? [])
    .filter((m): m is { name: string; size?: number; details?: { parameter_size?: string; family?: string } } => !!m.name)
    .map((m) => ({
      name: m.name,
      sizeBytes: typeof m.size === 'number' ? m.size : 0,
      paramSize: m.details?.parameter_size ?? null,
      family: m.details?.family ?? null
    }))
}

/** Model names only (bridge compatibility with older phones). */
export async function ollamaModels(): Promise<string[]> {
  return (await ollamaModelInfos()).map((m) => m.name)
}

/** Create an empty managed conversation (the UI then opens its chat tab). */
export async function ollamaNewChat(cwd: string, model: string): Promise<{ sessionId: string; filePath: string }> {
  const { id, filePath } = await createOllamaSession(cwd, model)
  logger.info('ollama', 'new managed chat', { id, cwd, model })
  return { sessionId: id, filePath }
}

/** Transport-agnostic hooks: the desktop wraps IPC, the mobile bridge wraps the
 *  encrypted WebSocket. Transcript CONTENT travels via the store file (watched
 *  by both surfaces) — these only carry state signals. */
export interface OllamaRunHooks {
  onBusy(busy: boolean): void
  onError(text: string): void
  /** The store file changed (new turn / stream flush) — refresh transcripts. */
  onChanged(): void
  /** Reply completed without error (store.model passed for the notification). */
  onDone?(model: string): void
}

/** Run one turn of a managed conversation: append the user message, stream the
 *  reply from the endpoint into the store, tally tokens. Single-writer per
 *  session across ALL surfaces (desktop + every phone) via the shared runs map. */
export async function ollamaRun(
  args: { sessionId: string; filePath: string; text: string },
  hooks: OllamaRunHooks
): Promise<void> {
  const emit = (ev: ChatEventBody): void => {
    if (ev.kind === 'busy') hooks.onBusy(ev.busy)
    else hooks.onError(ev.text)
  }
  const changed = hooks.onChanged
  if (runs.has(args.sessionId)) {
    emit({ kind: 'error', text: 'Une réponse est déjà en cours.' })
    return
  }
  const run: Run = { ac: new AbortController() }
  runs.set(args.sessionId, run)
  emit({ kind: 'busy', busy: true })

  let store: OllamaStore | null = null
  try {
    store = await readOllamaStore(args.filePath)
    const now = new Date().toISOString()
    store.messages.push({ role: 'user', content: args.text, timestamp: now })
    await writeOllamaStore(args.filePath, store)
    changed()

    // Project AI profile: Ollama reads no AGENTS.md/CLAUDE.md, so the profile
    // is injected as a system message AT REQUEST TIME (never persisted in the
    // store) — edits to the profile apply to the next turn immediately.
    const system = await buildProfileSystem(store.cwd).catch(() => null)
    const res = await fetch(`${await endpoint()}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: store.model,
        stream: true,
        messages: [
          ...(system ? [{ role: 'system', content: system }] : []),
          ...store.messages.map((m) => ({ role: m.role, content: m.content }))
        ]
      }),
      signal: run.ac.signal
    })
    if (!res.ok || !res.body) {
      const detail = await res.text().catch(() => '')
      throw new Error(`Ollama HTTP ${res.status}${detail ? ` — ${detail.slice(0, 200)}` : ''}`)
    }

    // The reply grows inside the store so the chat view streams it. Flushes are
    // throttled — every disk write triggers a renderer transcript reload.
    const assistant = { role: 'assistant' as const, content: '', timestamp: new Date().toISOString() }
    store.messages.push(assistant)
    let lastFlush = 0
    const flush = async (force = false): Promise<void> => {
      const t = Date.now()
      if (!force && t - lastFlush < 400) return
      lastFlush = t
      await writeOllamaStore(args.filePath, store as OllamaStore)
      changed()
    }

    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buf = ''
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buf += decoder.decode(value, { stream: true })
      let nl = buf.indexOf('\n')
      while (nl >= 0) {
        const line = buf.slice(0, nl).trim()
        buf = buf.slice(nl + 1)
        nl = buf.indexOf('\n')
        if (!line) continue
        let chunk: Record<string, unknown>
        try {
          chunk = JSON.parse(line) as Record<string, unknown>
        } catch {
          continue
        }
        const msg = chunk.message as { content?: string } | undefined
        if (typeof msg?.content === 'string') {
          assistant.content += msg.content
          await flush()
        }
        if (chunk.done === true) {
          const inTok = typeof chunk.prompt_eval_count === 'number' ? chunk.prompt_eval_count : 0
          const outTok = typeof chunk.eval_count === 'number' ? chunk.eval_count : 0
          store.usage.input += inTok
          store.usage.output += outTok
        }
        if (typeof chunk.error === 'string') throw new Error(chunk.error)
      }
    }
    await flush(true)
    hooks.onDone?.(store.model)
  } catch (e) {
    const aborted = run.ac.signal.aborted
    if (!aborted) {
      logger.warn('ollama', 'chat run failed', { err: String(e) })
      emit({ kind: 'error', text: String((e as Error)?.message ?? e) })
    }
    // Keep whatever partial answer landed; drop a dangling empty assistant turn.
    if (store) {
      const last = store.messages[store.messages.length - 1]
      if (last?.role === 'assistant' && last.content === '') store.messages.pop()
      await writeOllamaStore(args.filePath, store).catch(() => {})
      changed()
    }
  } finally {
    runs.delete(args.sessionId)
    emit({ kind: 'busy', busy: false })
  }
}

/** Desktop IPC wrapper over `ollamaRun` (chat:event + sessions:changed + a
 *  turn-done notification when the window isn't focused). */
export async function ollamaSend(
  sender: WebContents,
  args: { sessionId: string; filePath: string; text: string }
): Promise<void> {
  await ollamaRun(args, {
    onBusy: (busy) => {
      if (!sender.isDestroyed()) sender.send('chat:event', { sessionId: args.sessionId, kind: 'busy', busy })
    },
    onError: (text) => {
      if (!sender.isDestroyed()) sender.send('chat:event', { sessionId: args.sessionId, kind: 'error', text })
    },
    onChanged: () => {
      if (!sender.isDestroyed()) sender.send('sessions:changed')
    },
    onDone: (model) => {
      const win = BrowserWindow.fromWebContents(sender)
      void notifyTurnDone({ sessionId: args.sessionId, kind: 'ollama', focused: !!win?.isFocused(), title: model })
    }
  })
}

export function ollamaInterrupt(sessionId: string): void {
  try {
    runs.get(sessionId)?.ac.abort()
  } catch {
    /* ignore */
  }
}

/** Abort every in-flight run (called on quit). */
export function ollamaCloseAll(): void {
  for (const r of runs.values()) {
    try {
      r.ac.abort()
    } catch {
      /* ignore */
    }
  }
  runs.clear()
}
