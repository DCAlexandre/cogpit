/**
 * Universal multi-engine conversations — phase 2 of the piloting vision (#62).
 *
 * COGPIT owns the thread (like the managed Ollama store): every turn is a plain
 * message tagged with the ENGINE (and model) that handled it. Because the
 * history belongs to the app and not to any provider, the answering engine can
 * change mid-conversation — reach a Claude usage limit, continue on a local
 * model — without losing a single turn. One JSON file per conversation at
 * `<userData>/managed/chat/sessions/<uuid>.json`.
 *
 * Engine mechanics live in `src/main/chat/universal.ts`; this adapter makes the
 * conversations first-class citizens of the library (listed, searched,
 * previewed, costed — Claude turns are priced, local turns show “—”).
 */
import { mkdirSync } from 'fs'
import { readFile, stat, writeFile } from 'fs/promises'
import { basename, join } from 'path'
import { homedir } from 'os'
import { randomUUID } from 'crypto'
import { emptyBucket, summarizeUsage, type ModelUsageBucket } from '../lib/pricing'
import type { ParsedResult, ParsedSession, ResumeSpec, SessionAdapter, TranscriptMessage } from './types'

const MAX_PROMPT_LEN = 200
const MAX_SEARCH_LEN = 16000

export type UniEngine = 'claude-code' | 'ollama'

export interface UniMessage {
  role: 'user' | 'assistant' | 'system'
  content: string
  timestamp: string
  /** Engine that handled this turn. */
  engine?: UniEngine
  /** Concrete model behind an assistant turn (claude-opus-4-8, qwen2.5:14b…). */
  model?: string
  /** Tools consulted during this turn (shown as chips). */
  tools?: string[]
}

export interface UniUsageBucket {
  input: number
  output: number
  cacheRead: number
}

/** On-disk shape of one universal conversation. */
export interface UniStore {
  id: string
  cwd: string
  createdAt: string
  updatedAt: string
  /** Engine answering the NEXT turn (switchable at any time). */
  engine: UniEngine
  /** Model used for ollama turns. */
  ollamaModel: string | null
  /** Claude Agent SDK session chain (resume) behind claude turns. */
  claudeSessionId: string | null
  /** How many store messages the Claude chain has already seen natively —
   *  turns beyond this (handled by another engine) ride a catch-up block. */
  claudeSyncedUpTo: number
  /** Per-MODEL token tally (Claude models are priced by pricing.ts). */
  usage: Record<string, UniUsageBucket>
  /** Set when the conversation was produced by a scheduled routine (phase 3). */
  routine?: { id: string; name: string }
  messages: UniMessage[]
}

/** Store root: Cogpit's own userData (env override for tests / headless). */
export function uniRoot(): string {
  if (process.env.COGPIT_CHAT_STORE) return process.env.COGPIT_CHAT_STORE
  try {
    // Lazy so the adapter stays importable outside Electron (selftests).
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { app } = require('electron') as typeof import('electron')
    return join(app.getPath('userData'), 'managed', 'chat')
  } catch {
    return join(homedir(), '.cogpit', 'managed', 'chat')
  }
}

export function uniSessionsDir(): string {
  return join(uniRoot(), 'sessions')
}

export async function readUniStore(filePath: string): Promise<UniStore> {
  return JSON.parse(await readFile(filePath, 'utf8')) as UniStore
}

export async function writeUniStore(filePath: string, data: UniStore): Promise<void> {
  data.updatedAt = new Date().toISOString()
  await writeFile(filePath, JSON.stringify(data, null, 1), 'utf8')
}

/** Create an empty universal conversation and return its id + path. */
export async function createUniSession(
  cwd: string,
  engine: UniEngine,
  ollamaModel: string | null,
  seed?: { system?: string; routine?: { id: string; name: string } }
): Promise<{ id: string; filePath: string }> {
  const dir = uniSessionsDir()
  mkdirSync(dir, { recursive: true })
  const id = randomUUID()
  const now = new Date().toISOString()
  const store: UniStore = {
    id,
    cwd,
    createdAt: now,
    updatedAt: now,
    engine,
    ollamaModel,
    claudeSessionId: null,
    claudeSyncedUpTo: 0,
    usage: {},
    ...(seed?.routine ? { routine: seed.routine } : {}),
    messages: seed?.system ? [{ role: 'system', content: seed.system, timestamp: now }] : []
  }
  const filePath = join(dir, `${id}.json`)
  await writeFile(filePath, JSON.stringify(store, null, 1), 'utf8')
  return { id, filePath }
}

async function parse(filePath: string, projectDir: string): Promise<ParsedResult> {
  const st = await stat(filePath)
  const store = await readUniStore(filePath)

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

  const usageByModel = new Map<string, ModelUsageBucket>()
  for (const [model, u] of Object.entries(store.usage)) {
    const b = emptyBucket()
    b.inputTokens = u.input
    b.outputTokens = u.output
    b.cacheReadTokens = u.cacheRead
    usageByModel.set(model, b)
  }

  const title = store.routine ? `⏱ ${store.routine.name}` : (firstPrompt ?? 'Multi-engine chat')
  const session: ParsedSession = {
    id: store.id,
    filePath,
    projectDir,
    cwd: store.cwd || null,
    projectName: store.cwd ? basename(store.cwd) || store.cwd : `Chat · ${store.id.slice(0, 8)}`,
    title,
    titleSource: firstPrompt ? 'firstMessage' : 'none',
    gitBranch: null,
    // `version` surfaces the CURRENT engine in rows/labels (model for ollama).
    version: store.engine === 'ollama' ? (store.ollamaModel ?? 'ollama') : 'claude',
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
  const store = await readUniStore(filePath)
  return store.messages.slice(0, maxMessages).map((m) => ({
    role: m.role,
    text: m.content,
    timestamp: m.timestamp ?? null,
    tools: m.tools ?? []
  }))
}

// Universal conversations never open in a terminal — the renderer routes them
// to the chat view. Honest specs to satisfy the contract.
function resumeSpec(session: ParsedSession): ResumeSpec {
  const cwd = session.cwd || process.cwd()
  return { command: 'cogpit-chat', args: [session.id], cwd, display: `cogpit chat ${session.id.slice(0, 8)}` }
}

function newSessionSpec(cwd: string): ResumeSpec {
  return { command: 'cogpit-chat', args: [], cwd, display: 'cogpit chat' }
}

export const universalChatAdapter: SessionAdapter = {
  id: 'cogpit-chat',
  label: 'Multi-engine chat',
  kind: 'managed',
  available: () => true,
  canLaunch: () => true,
  rootDir: uniRoot,
  isSessionFile: (fileName) => /\.json$/i.test(fileName),
  parse,
  readTranscript,
  resumeSpec,
  newSessionSpec
}
