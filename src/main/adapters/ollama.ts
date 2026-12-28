/**
 * Ollama managed connector — the first `kind: 'managed'` adapter.
 *
 * Unlike scanner connectors, there is no external CLI writing session files:
 * COGPIT OWNS the store and runs the chat loop itself against an Ollama
 * endpoint (see `src/main/chat/ollama.ts`). One JSON file per conversation at
 * `<userData>/managed/ollama/sessions/<uuid>.json`, holding the full thread,
 * the model and a running token tally — so managed conversations are listed,
 * searched, previewed and costed exactly like CLI sessions.
 *
 * "Resuming" a managed session never spawns a terminal: the UI opens the chat
 * view and the driver continues the thread. `resumable: true` expresses that
 * the conversation can be continued; the renderer routes it to chat.
 */
import { mkdirSync } from 'fs'
import { readFile, stat, writeFile } from 'fs/promises'
import { basename, join } from 'path'
import { homedir } from 'os'
import { randomUUID } from 'crypto'
import { emptyBucket, summarizeUsage, type ModelUsageBucket } from '../lib/pricing'
import type { ParsedResult, ParsedSession, ResumeSpec, SessionAdapter, TranscriptMessage } from './types'

const MAX_PROMPT_LEN = 200
/** Upper bound on the per-session search blob (chars). Keeps the index small. */
const MAX_SEARCH_LEN = 16000

/** Store root: Cogpit's own userData (env override for tests / headless runs,
 *  homedir fallback when Electron isn't around — e.g. the selftest bundle). */
export function ollamaRoot(): string {
  if (process.env.COGPIT_OLLAMA_STORE) return process.env.COGPIT_OLLAMA_STORE
  try {
    // Lazy so the adapter stays importable outside Electron (selftests).
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { app } = require('electron') as typeof import('electron')
    return join(app.getPath('userData'), 'managed', 'ollama')
  } catch {
    return join(homedir(), '.cogpit', 'managed', 'ollama')
  }
}

/** The scan walks <root>/<projectDir>/… — sessions live in one `sessions/` dir. */
export function ollamaSessionsDir(): string {
  return join(ollamaRoot(), 'sessions')
}

export interface OllamaMessage {
  role: 'user' | 'assistant' | 'system'
  content: string
  timestamp: string
  /** Repo tools consulted during this assistant turn (shown as chips). */
  tools?: string[]
}

/** On-disk shape of one managed conversation. */
export interface OllamaStore {
  id: string
  cwd: string
  model: string
  createdAt: string
  updatedAt: string
  /** Running token tally, accumulated from Ollama's eval counters. */
  usage: { input: number; output: number }
  messages: OllamaMessage[]
}

export async function readOllamaStore(filePath: string): Promise<OllamaStore> {
  return JSON.parse(await readFile(filePath, 'utf8')) as OllamaStore
}

export async function writeOllamaStore(filePath: string, data: OllamaStore): Promise<void> {
  data.updatedAt = new Date().toISOString()
  await writeFile(filePath, JSON.stringify(data, null, 1), 'utf8')
}

/** Create an empty managed conversation and return its id + path. */
export async function createOllamaSession(cwd: string, model: string): Promise<{ id: string; filePath: string }> {
  const dir = ollamaSessionsDir()
  mkdirSync(dir, { recursive: true })
  const id = randomUUID()
  const now = new Date().toISOString()
  const store: OllamaStore = {
    id,
    cwd,
    model,
    createdAt: now,
    updatedAt: now,
    usage: { input: 0, output: 0 },
    messages: []
  }
  const filePath = join(dir, `${id}.json`)
  await writeFile(filePath, JSON.stringify(store, null, 1), 'utf8')
  return { id, filePath }
}

async function parse(filePath: string, projectDir: string): Promise<ParsedResult> {
  const st = await stat(filePath)
  const store = await readOllamaStore(filePath)

  let firstPrompt: string | null = null
  const searchParts: string[] = []
  let searchLen = 0
  for (const m of store.messages) {
    if (m.role === 'user' && !firstPrompt) firstPrompt = m.content.slice(0, MAX_PROMPT_LEN)
    if (searchLen < MAX_SEARCH_LEN) {
      const chunk = m.content.slice(0, MAX_SEARCH_LEN - searchLen)
      searchParts.push(chunk)
      searchLen += chunk.length
    }
  }

  // Local inference is free — the tally still shows volume; cost stays “—”
  // because local model names have no entry in pricing.ts.
  const usageByModel = new Map<string, ModelUsageBucket>()
  if (store.usage.input > 0 || store.usage.output > 0) {
    const b = emptyBucket()
    b.inputTokens = store.usage.input
    b.outputTokens = store.usage.output
    usageByModel.set(store.model, b)
  }

  const session: ParsedSession = {
    id: store.id,
    filePath,
    projectDir,
    cwd: store.cwd || null,
    projectName: store.cwd ? basename(store.cwd) || store.cwd : `Ollama · ${store.id.slice(0, 8)}`,
    title: firstPrompt ?? `${store.model}`,
    titleSource: firstPrompt ? 'firstMessage' : 'none',
    gitBranch: null,
    version: store.model,
    messageCount: store.messages.filter((m) => m.role !== 'system').length,
    createdAt: store.createdAt,
    updatedAt: store.updatedAt ?? new Date(st.mtimeMs).toISOString(),
    sizeBytes: st.size,
    isAgent: false,
    resumable: true,
    firstPrompt,
    usage: summarizeUsage(usageByModel)
  }
  return { session, searchText: searchParts.join(' ').toLowerCase() }
}

async function readTranscript(filePath: string, maxMessages = 2000): Promise<TranscriptMessage[]> {
  const store = await readOllamaStore(filePath)
  return store.messages.slice(0, maxMessages).map((m) => ({
    role: m.role,
    text: m.content,
    timestamp: m.timestamp ?? null,
    tools: m.tools ?? []
  }))
}

// Managed sessions are never opened in a terminal — the renderer routes them to
// the chat view. These specs exist to satisfy the contract and stay honest if
// something ever forces a terminal open.
function resumeSpec(session: ParsedSession): ResumeSpec {
  const cwd = session.cwd || process.cwd()
  return { command: 'ollama', args: ['run', session.version ?? ''], cwd, display: `ollama run ${session.version ?? ''}` }
}

function newSessionSpec(cwd: string): ResumeSpec {
  return { command: 'ollama', args: [], cwd, display: 'ollama' }
}

export const ollamaAdapter: SessionAdapter = {
  id: 'ollama',
  label: 'Ollama (local)',
  kind: 'managed',
  // The store is Cogpit's own — it always "exists"; endpoint reachability is
  // surfaced where it matters (the model list in Settings / chat errors).
  available: () => true,
  // Managed engine is self-contained — launchable whenever enabled (a missing
  // model/endpoint is surfaced when the chat actually starts).
  canLaunch: () => true,
  rootDir: ollamaRoot,
  isSessionFile: (fileName) => /^[0-9a-f]{8}-[0-9a-f-]{27}\.json$/i.test(fileName),
  parse,
  readTranscript,
  resumeSpec,
  newSessionSpec
}
