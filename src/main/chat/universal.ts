/**
 * Universal multi-engine chat engine — phase 2 of the piloting vision (#62).
 *
 * Cogpit owns the thread (see adapters/universalChat.ts); each turn is answered
 * by the conversation's CURRENT engine:
 *  - 'ollama'      → the same streaming + read-only-tools loop as the managed
 *                    Ollama connector (full history recomposed every turn).
 *  - 'claude-code' → an Agent SDK session chain (resume): cheap and cache-warm
 *                    while consecutive turns stay on Claude; turns handled by
 *                    ANOTHER engine in between ride a catch-up block.
 *
 * FAILOVER is propose-first: when an engine fails on a limit-shaped error, the
 * UI gets a 'limit' event naming the suggested fallback; one tap re-runs the
 * SAME user turn on the other engine (the turn is already in the store — the
 * retry never duplicates it). HANDOFF turns an existing (agentic) Claude Code
 * session into a universal conversation seeded with a summary written by the
 * local model — both sizes are logged so summary-vs-full stays a measured
 * decision, and the seed never invents: the prompt forbids filling gaps.
 */
import { BrowserWindow, type WebContents } from 'electron'
import { getSettings } from '../lib/meta'
import { buildProfileSystem } from '../lib/projectProfile'
import { notifyTurnDone } from '../lib/notify'
import { readTranscriptFor } from '../adapters'
import {
  createUniSession,
  readUniStore,
  writeUniStore,
  type UniEngine,
  type UniStore
} from '../adapters/universalChat'
import { runOllamaTurn } from './ollama'
import { claudeExe, loadSdk, makeCanUseTool } from './desktop'
import { logger } from '../lib/logger'

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface UniRunHooks {
  onBusy(busy: boolean): void
  onError(text: string): void
  /** The store file changed — refresh transcripts. */
  onChanged(): void
  /** Permission request from a Claude turn (Allow/Deny card). */
  onPermission?(id: string, tool: string, input: unknown): void
  /** `engine` hit a limit-shaped error; `next` is the suggested fallback. */
  onLimit?(engine: UniEngine, next: UniEngine): void
  onDone?(engineLabel: string): void
}

interface Run {
  ac: AbortController
}
const runs = new Map<string, Run>()

/** Errors that read as "this provider is throttled/exhausted", not "bug". */
const LIMIT_RE = /rate.?limit|usage limit|limit (reached|exceeded)|too many requests|\b429\b|overloaded|quota|insufficient.*credit|capacity/i

const other = (e: UniEngine): UniEngine => (e === 'claude-code' ? 'ollama' : 'claude-code')

export async function universalNewChat(
  cwd: string,
  engine: UniEngine,
  ollamaModel?: string | null,
  seed?: { system?: string; routine?: { id: string; name: string } }
): Promise<{ sessionId: string; filePath: string }> {
  const model = ollamaModel ?? (await getSettings()).ollamaModel ?? null
  const { id, filePath } = await createUniSession(cwd, engine, model || null, seed)
  logger.info('uni', 'new universal chat', { id, cwd, engine, model })
  return { sessionId: id, filePath }
}

/** Run one turn. `engine` overrides (and persists) the conversation's engine;
 *  `retry` re-runs the LAST user turn instead of appending a new one. */
export async function universalRun(
  args: { sessionId: string; filePath: string; text: string; engine?: UniEngine; retry?: boolean },
  hooks: UniRunHooks
): Promise<void> {
  if (runs.has(args.sessionId)) {
    hooks.onError('Une réponse est déjà en cours.')
    return
  }
  const run: Run = { ac: new AbortController() }
  runs.set(args.sessionId, run)
  hooks.onBusy(true)

  let store: UniStore | null = null
  try {
    store = await readUniStore(args.filePath)
    if (args.engine) store.engine = args.engine
    const engine = store.engine
    let text = args.text
    if (args.retry) {
      const lastUser = [...store.messages].reverse().find((m) => m.role === 'user')
      if (!lastUser) throw new Error('Rien à rejouer.')
      text = lastUser.content
    } else {
      store.messages.push({ role: 'user', content: text, timestamp: new Date().toISOString(), engine })
    }
    await writeUniStore(args.filePath, store)
    hooks.onChanged()

    const assistant: UniStore['messages'][number] = {
      role: 'assistant',
      content: '',
      timestamp: new Date().toISOString(),
      engine
    }
    store.messages.push(assistant)
    let lastFlush = 0
    const flush = async (force = false): Promise<void> => {
      const t = Date.now()
      if (!force && t - lastFlush < 400) return
      lastFlush = t
      await writeUniStore(args.filePath, store as UniStore)
      hooks.onChanged()
    }

    try {
      if (engine === 'ollama') await ollamaEngineTurn(store, assistant, flush, run.ac.signal)
      else await claudeEngineTurn(store, assistant, text, flush, run.ac.signal, hooks)
      await flush(true)
      hooks.onDone?.(engine === 'ollama' ? (store.ollamaModel ?? 'ollama') : 'Claude')
    } catch (e) {
      if (run.ac.signal.aborted) return
      const msg = String((e as Error)?.message ?? e)
      // Drop the empty assistant placeholder before surfacing the failure.
      const last = store.messages[store.messages.length - 1]
      if (last === assistant && assistant.content === '') store.messages.pop()
      await writeUniStore(args.filePath, store).catch(() => {})
      hooks.onChanged()
      if (LIMIT_RE.test(msg)) {
        logger.info('uni', 'limit-shaped failure — proposing failover', { engine, msg: msg.slice(0, 160) })
        hooks.onLimit?.(engine, other(engine))
      } else {
        logger.warn('uni', 'turn failed', { engine, err: msg.slice(0, 300) })
        hooks.onError(msg)
      }
    }
  } catch (e) {
    if (!run.ac.signal.aborted) hooks.onError(String((e as Error)?.message ?? e))
  } finally {
    runs.delete(args.sessionId)
    hooks.onBusy(false)
  }
}

async function ollamaEngineTurn(
  store: UniStore,
  assistant: UniStore['messages'][number],
  flush: (force?: boolean) => Promise<void>,
  signal: AbortSignal
): Promise<void> {
  const settings = await getSettings()
  const model = store.ollamaModel || settings.ollamaModel
  if (!model) throw new Error('Aucun modèle Ollama configuré (Réglages → Ollama).')
  assistant.model = model
  const system = await buildProfileSystem(store.cwd).catch(() => null)
  await runOllamaTurn({
    model,
    cwd: store.cwd,
    messages: [
      ...(system ? [{ role: 'system', content: system }] : []),
      // Full prior history (whatever engine produced it) minus the placeholder.
      ...store.messages.slice(0, -1).map((m) => ({ role: m.role, content: m.content }))
    ],
    signal,
    toolsEnabled: settings.ollamaTools !== false,
    onDelta: async (t) => {
      assistant.content += t
      await flush()
    },
    onToolUsed: async (name) => {
      assistant.tools = [...(assistant.tools ?? []), name]
      await flush()
    },
    onUsage: (inTok, outTok) => {
      const b = (store.usage[model] ??= { input: 0, output: 0, cacheRead: 0 })
      b.input += inTok
      b.output += outTok
    }
  })
}

async function claudeEngineTurn(
  store: UniStore,
  assistant: UniStore['messages'][number],
  text: string,
  flush: (force?: boolean) => Promise<void>,
  signal: AbortSignal,
  hooks: UniRunHooks
): Promise<void> {
  const sdk = await loadSdk()
  if (!sdk || typeof sdk.query !== 'function') throw new Error('Agent SDK indisponible.')

  // Turns Claude's chain hasn't seen natively (handled by another engine, or
  // the seed of a handoff) ride a catch-up block ahead of the user text.
  const missed = store.messages
    .slice(store.claudeSyncedUpTo, -2) // exclude the new user turn + placeholder
    .filter((m) => m.content.trim())
  const catchUp = missed.length
    ? `[Context — turns of THIS conversation handled outside your session:]\n${missed
        .map((m) => `${m.role}${m.model ? ` (${m.model})` : ''}: ${m.content.slice(0, 4000)}`)
        .join('\n')}\n[End context — do not re-answer them, just account for them.]\n\n`
    : ''

  const canUseTool = makeCanUseTool((id, tool, input) => hooks.onPermission?.(id, tool, input))
  const ac = new AbortController()
  const onAbort = (): void => ac.abort()
  signal.addEventListener('abort', onAbort)
  try {
    const q = sdk.query({
      prompt: catchUp + text,
      options: {
        resume: store.claudeSessionId ?? undefined,
        cwd: store.cwd || undefined,
        canUseTool,
        abortController: ac,
        pathToClaudeCodeExecutable: await claudeExe(),
        settingSources: ['user', 'project', 'local'],
        systemPrompt: { type: 'preset', preset: 'claude_code' },
        permissionMode: 'auto'
      }
    })
    for await (const msg of q as AsyncIterable<any>) {
      if (signal.aborted) break
      if (msg?.type === 'system' && typeof msg.session_id === 'string' && msg.session_id) {
        store.claudeSessionId = msg.session_id
      }
      if (msg?.type === 'assistant') {
        const m = msg.message ?? {}
        if (typeof m.model === 'string' && m.model) assistant.model = m.model
        const blocks = Array.isArray(m.content) ? m.content : []
        for (const b of blocks) {
          if (b?.type === 'text' && typeof b.text === 'string') {
            assistant.content += (assistant.content ? '\n' : '') + b.text
            await flush()
          } else if (b?.type === 'tool_use' && typeof b.name === 'string') {
            assistant.tools = [...(assistant.tools ?? []), b.name]
            await flush()
          }
        }
      }
      if (msg?.type === 'result') {
        if (msg.subtype && msg.subtype !== 'success') {
          throw new Error(String(msg.errors?.[0] ?? msg.result ?? msg.subtype))
        }
        const u = msg.usage ?? {}
        const model = assistant.model ?? 'claude'
        const b = (store.usage[model] ??= { input: 0, output: 0, cacheRead: 0 })
        b.input += typeof u.input_tokens === 'number' ? u.input_tokens : 0
        b.output += typeof u.output_tokens === 'number' ? u.output_tokens : 0
        b.cacheRead += typeof u.cache_read_input_tokens === 'number' ? u.cache_read_input_tokens : 0
        break
      }
    }
    // Claude is now current with the whole thread.
    store.claudeSyncedUpTo = store.messages.length
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}

export function universalInterrupt(sessionId: string): void {
  try {
    runs.get(sessionId)?.ac.abort()
  } catch {
    /* ignore */
  }
}

export function universalCloseAll(): void {
  for (const r of runs.values()) {
    try {
      r.ac.abort()
    } catch {
      /* ignore */
    }
  }
  runs.clear()
}

// --- Handoff: agentic Claude session → universal conversation ---------------

const HANDOFF_FULL_CAP = 24000

/** Seed a universal conversation from an existing session's transcript. The
 *  summary is written by the LOCAL model (free, private); if no local model is
 *  reachable the capped transcript tail seeds the conversation instead. Both
 *  sizes are logged — summary-vs-full stays a measured tradeoff. */
export async function universalHandoff(args: {
  filePath: string
  cwd: string | null
  title: string
}): Promise<{ sessionId: string; filePath: string }> {
  const transcript = await readTranscriptFor(args.filePath)
  const full = transcript
    .filter((m) => (m.role === 'user' || m.role === 'assistant') && m.text.trim())
    .map((m) => `${m.role}: ${m.text}`)
    .join('\n')
  const fullTail = full.length > HANDOFF_FULL_CAP ? `…\n${full.slice(-HANDOFF_FULL_CAP)}` : full

  const settings = await getSettings()
  let summary: string | null = null
  if (settings.ollamaModel) {
    try {
      let out = ''
      await runOllamaTurn({
        model: settings.ollamaModel,
        cwd: '',
        toolsEnabled: false,
        signal: AbortSignal.timeout(120_000),
        messages: [
          {
            role: 'system',
            content:
              'You summarize a coding-assistant conversation so ANOTHER assistant can continue seamlessly. ' +
              'Cover: the goal, key decisions, current state, pending work, important file paths. ' +
              'Reply in the conversation language. Be strictly factual — write "unknown" rather than guessing.'
          },
          { role: 'user', content: fullTail }
        ],
        onDelta: (t) => {
          out += t
        },
        onToolUsed: () => {},
        onUsage: () => {}
      })
      summary = out.trim() || null
    } catch (e) {
      logger.info('uni', 'handoff summary unavailable — falling back to transcript tail', { err: String(e) })
    }
  }
  logger.info('uni', 'handoff sizes (measured)', {
    fullChars: full.length,
    cappedChars: fullTail.length,
    summaryChars: summary?.length ?? null
  })

  const seed =
    `Handoff from the session "${args.title}".\n\n` +
    (summary ? `Summary (by ${settings.ollamaModel}):\n${summary}` : `Transcript tail:\n${fullTail}`)
  return universalNewChat(args.cwd ?? '', 'ollama', settings.ollamaModel || null, { system: seed })
}

// --- Desktop IPC wrapper -----------------------------------------------------

export async function universalSend(
  sender: WebContents,
  args: { sessionId: string; filePath: string; text: string; engine?: UniEngine; retry?: boolean }
): Promise<void> {
  const emit = (body: Record<string, unknown>): void => {
    if (!sender.isDestroyed()) sender.send('chat:event', { sessionId: args.sessionId, ...body })
  }
  await universalRun(args, {
    onBusy: (busy) => emit({ kind: 'busy', busy }),
    onError: (text) => emit({ kind: 'error', text }),
    onChanged: () => {
      if (!sender.isDestroyed()) sender.send('sessions:changed')
    },
    onPermission: (id, tool, input) => emit({ kind: 'permission', id, tool, input }),
    onLimit: (engine, next) => emit({ kind: 'limit', engine, next }),
    onDone: (label) => {
      const win = BrowserWindow.fromWebContents(sender)
      void notifyTurnDone({ sessionId: args.sessionId, kind: 'ollama', focused: !!win?.isFocused(), title: label })
    }
  })
}
