/**
 * Desktop interactive chat engine.
 *
 * Drives a Claude Code session straight from the desktop renderer via the Claude
 * Agent SDK (`query`) — the same machinery the mobile bridge uses, but wired to
 * IPC instead of a WebSocket. The SDK appends to the SAME session .jsonl, so the
 * chat view renders the content from the transcript tail; here we only surface
 * the "busy" state and forward tool-permission requests as Allow/Deny cards.
 *
 * No transcript corruption: a session shown in chat mode has its terminal pty
 * unmounted (killed) by the renderer, so only one writer (this SDK query) is ever
 * active for it. The SDK is ESM-only, loaded via a runtime import() hidden from
 * the bundler; if it can't load, chat input reports an error and the view stays
 * read-only.
 */
import type { WebContents } from 'electron'
import { resolveClaude } from '../mobile/claudeBin'
import { logger } from '../lib/logger'

// A ChatEvent minus its sessionId (added by `emit`). Spelled out rather than
// Omit<ChatEvent, 'sessionId'> because Omit over a union keeps only shared keys.
type ChatEventBody =
  | { kind: 'busy'; busy: boolean }
  | { kind: 'permission'; id: string; tool: string; input: unknown }
  | { kind: 'error'; text: string }

/* eslint-disable @typescript-eslint/no-explicit-any */

// Hide the dynamic import from Rollup so it stays a real runtime ESM import.
const dynamicImport = new Function('m', 'return import(m)') as (m: string) => Promise<any>

let sdkPromise: Promise<any> | null = null
/** Shared SDK loader (null when unavailable) — also used by chat/universal.ts. */
export async function loadSdk(): Promise<any> {
  if (!sdkPromise) {
    sdkPromise = dynamicImport('@anthropic-ai/claude-agent-sdk').catch((e) => {
      logger.info('chat', 'agent SDK unavailable — chat read-only', { err: String(e) })
      return null
    })
  }
  return sdkPromise
}

let claudePath: string | null | undefined
export async function claudeExe(): Promise<string | undefined> {
  if (claudePath === undefined) claudePath = (await resolveClaude()).path
  return claudePath ?? undefined
}

interface Run {
  ac: AbortController | null
  busy: boolean
}
// sessionId -> in-flight run. Single-writer per session on the desktop side.
const runs = new Map<string, Run>()
// permission id -> resolver. Ids are globally unique (chat-wide counter).
const perms = new Map<string, (allow: boolean) => void>()
let permSeq = 0

export async function chatAvailable(): Promise<boolean> {
  const sdk = await loadSdk()
  return !!(sdk && typeof sdk.query === 'function')
}

export async function chatSend(
  sender: WebContents,
  args: { sessionId: string; cwd: string | null; text: string }
): Promise<void> {
  const emit = (ev: ChatEventBody): void => {
    if (!sender.isDestroyed()) sender.send('chat:event', { sessionId: args.sessionId, ...ev })
  }
  const sdk = await loadSdk()
  if (!sdk || typeof sdk.query !== 'function') {
    emit({ kind: 'error', text: 'Agent SDK indisponible.' })
    return
  }
  const existing = runs.get(args.sessionId)
  if (existing?.busy) {
    emit({ kind: 'error', text: 'Une réponse est déjà en cours.' })
    return
  }
  const run: Run = { ac: new AbortController(), busy: true }
  runs.set(args.sessionId, run)
  emit({ kind: 'busy', busy: true })

  const canUseTool = async (toolName: string, input: Record<string, unknown>): Promise<any> => {
    const id = `cp${++permSeq}`
    emit({ kind: 'permission', id, tool: toolName, input })
    const allow = await new Promise<boolean>((resolve) => perms.set(id, resolve))
    perms.delete(id)
    return allow
      ? { behavior: 'allow', updatedInput: input }
      : { behavior: 'deny', message: 'Refusé depuis Cogpit' }
  }

  try {
    const q = sdk.query({
      prompt: args.text,
      options: {
        resume: args.sessionId,
        cwd: args.cwd ?? undefined,
        canUseTool,
        abortController: run.ac,
        pathToClaudeCodeExecutable: await claudeExe()
      }
    })
    for await (const msg of q as AsyncIterable<any>) {
      if (run.ac?.signal.aborted) break
      if (msg?.type === 'result') break
      if (msg?.type === 'assistant' && msg.message?.error) {
        emit({ kind: 'error', text: `Erreur Claude : ${msg.message.error}` })
      }
    }
  } catch (e) {
    logger.warn('chat', 'run failed', { err: String(e) })
    emit({ kind: 'error', text: String((e as Error)?.message ?? e) })
  } finally {
    run.busy = false
    run.ac = null
    emit({ kind: 'busy', busy: false })
  }
}

export function chatPermission(id: string, allow: boolean): void {
  perms.get(id)?.(allow)
}

/** Build a `canUseTool` backed by the SHARED permission registry, so the
 *  existing Allow/Deny plumbing (chat:permission → chatPermission) also serves
 *  the universal multi-engine chat's Claude turns. */
export function makeCanUseTool(
  emitPermission: (id: string, tool: string, input: unknown) => void
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): (toolName: string, input: Record<string, unknown>) => Promise<any> {
  return async (toolName, input) => {
    const id = `cp${++permSeq}`
    emitPermission(id, toolName, input)
    const allow = await new Promise<boolean>((resolve) => perms.set(id, resolve))
    perms.delete(id)
    return allow ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: 'Refusé depuis Cogpit' }
  }
}

export function chatInterrupt(sessionId: string): void {
  try {
    runs.get(sessionId)?.ac?.abort()
  } catch {
    /* ignore */
  }
}

/** Abort every in-flight run and deny pending permissions (called on quit). */
export function chatCloseAll(): void {
  for (const r of runs.values()) {
    try {
      r.ac?.abort()
    } catch {
      /* ignore */
    }
  }
  for (const resolve of perms.values()) resolve(false)
  perms.clear()
  runs.clear()
}
