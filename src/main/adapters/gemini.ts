/**
 * Gemini CLI adapter (https://github.com/google-gemini/gemini-cli).
 *
 * The Gemini CLI stores resumable sessions per project under
 * `~/.gemini/tmp/<sha256(projectRoot)>/chats/session-*.json` — one JSON file per
 * conversation with a `sessionId`, timestamps and a flat `messages` array. The
 * same hash dir also holds `logs.json`, `shell_history` and `checkpoint-*.json`
 * (chats saved via `/chat save`), none of which are resumable sessions — the
 * file-name filter keeps them out.
 *
 * Two known limitations, deliberate for this first version:
 *  - The project hash is NOT reversible, and session files don't carry the
 *    project path, so `cwd` is null and sessions group under `dir:<hash>` with a
 *    short-hash label. (Follow-up idea: hash the cwds already known from other
 *    connectors and match them against the dir names.)
 *  - `/chat save` checkpoints use a different schema and are skipped.
 *
 * Built from the documented store format — validate against a real `~/.gemini`
 * before relying on it (tracked in the connectors issue).
 */
import { readFile, stat } from 'fs/promises'
import { existsSync } from 'fs'
import { homedir } from 'os'
import { basename, join } from 'path'
import { emptyBucket, summarizeUsage, type ModelUsageBucket } from '../lib/pricing'
import type { ParsedResult, ParsedSession, ResumeSpec, SessionAdapter } from './types'

const MAX_PROMPT_LEN = 200
/** Upper bound on the per-session search blob (chars). Keeps the index small. */
const MAX_SEARCH_LEN = 16000

/** Store root. Env override so the selftest can point at a fixture tree. */
function geminiRoot(): string {
  return process.env.COGPIT_GEMINI_ROOT || join(homedir(), '.gemini', 'tmp')
}

function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v ? v : null
}

interface GeminiMessage {
  type?: unknown
  role?: unknown
  content?: unknown
  text?: unknown
  timestamp?: unknown
  model?: unknown
  tokens?: unknown
}

/** The conversation text of one message, whatever field this CLI version used. */
function messageText(m: GeminiMessage): string | null {
  if (typeof m.content === 'string') return m.content
  if (typeof m.text === 'string') return m.text
  return null
}

/** user / model / other — `type` in current files, `role` kept as a fallback. */
function messageRole(m: GeminiMessage): 'user' | 'model' | 'other' {
  const r = str(m.type) ?? str(m.role) ?? ''
  if (r === 'user') return 'user'
  if (r === 'gemini' || r === 'model' || r === 'assistant') return 'model'
  return 'other'
}

async function parse(filePath: string, projectDir: string): Promise<ParsedResult> {
  const st = await stat(filePath)
  const raw = JSON.parse(await readFile(filePath, 'utf8')) as Record<string, unknown>
  const messages: GeminiMessage[] = Array.isArray(raw.messages) ? (raw.messages as GeminiMessage[]) : []

  let firstPrompt: string | null = null
  let messageCount = 0
  const searchParts: string[] = []
  let searchLen = 0
  const usageByModel = new Map<string, ModelUsageBucket>()

  for (const m of messages) {
    const role = messageRole(m)
    if (role === 'other') continue
    messageCount++
    const text = messageText(m)
    if (text) {
      if (role === 'user' && !firstPrompt) firstPrompt = text.slice(0, MAX_PROMPT_LEN)
      if (searchLen < MAX_SEARCH_LEN) {
        const chunk = text.slice(0, MAX_SEARCH_LEN - searchLen)
        searchParts.push(chunk)
        searchLen += chunk.length
      }
    }
    // Model turns carry a token tally; `thoughts` are billed as output. Gemini
    // models have no entry in pricing.ts, so cost stays null ("—" in the UI)
    // while token counts still display.
    if (role === 'model') {
      const tk = (m.tokens ?? null) as Record<string, unknown> | null
      if (tk && typeof tk === 'object') {
        const model = str(m.model) ?? 'gemini'
        let b = usageByModel.get(model)
        if (!b) {
          b = emptyBucket()
          usageByModel.set(model, b)
        }
        b.inputTokens += num(tk.input)
        b.outputTokens += num(tk.output) + num(tk.thoughts)
        b.cacheReadTokens += num(tk.cached)
      }
    }
  }

  // The project hash is opaque — label the project by its short hash until a
  // real cwd can be recovered.
  const cwd = str(raw.projectRoot) ?? str(raw.workspaceDir) ?? str(raw.cwd)
  const id = str(raw.sessionId) ?? basename(filePath).replace(/\.json$/i, '')
  const createdAt = str(raw.startTime)
  const updatedAt = str(raw.lastUpdated) ?? new Date(st.mtimeMs).toISOString()

  const session: ParsedSession = {
    id,
    filePath,
    projectDir,
    cwd,
    projectName: cwd ? basename(cwd) : `Gemini · ${projectDir.slice(0, 8)}`,
    title: firstPrompt ?? `Gemini ${id.slice(0, 8)}`,
    titleSource: firstPrompt ? 'firstMessage' : 'none',
    gitBranch: null,
    version: str(raw.cliVersion),
    messageCount,
    createdAt,
    updatedAt,
    sizeBytes: st.size,
    isAgent: false,
    firstPrompt,
    usage: summarizeUsage(usageByModel)
  }
  return { session, searchText: searchParts.join(' ').toLowerCase() }
}

function resumeSpec(session: ParsedSession): ResumeSpec {
  const cwd = session.cwd || process.cwd()
  return {
    command: 'gemini',
    args: ['--resume', session.id],
    cwd,
    display: `gemini --resume ${session.id}`
  }
}

function newSessionSpec(cwd: string): ResumeSpec {
  return {
    command: 'gemini',
    args: [],
    cwd,
    display: 'gemini'
  }
}

export const geminiAdapter: SessionAdapter = {
  id: 'gemini-cli',
  label: 'Gemini CLI',
  kind: 'scanner',
  // Only light up when the CLI has actually written its store.
  available: () => existsSync(geminiRoot()),
  rootDir: geminiRoot,
  // `chats/session-*.json` only — logs.json, shell_history and checkpoint-*.json
  // live in the same tree and are not resumable sessions.
  isSessionFile: (fileName) => /^session-.*\.json$/i.test(fileName),
  parse,
  resumeSpec,
  newSessionSpec
}
