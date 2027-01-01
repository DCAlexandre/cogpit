/**
 * Gemini CLI / Antigravity (`agy`) adapter.
 *
 * Google replaced gemini-cli with the Antigravity CLI (binary `agy`, Go
 * rewrite) in June 2026; only Enterprise installs keep a maintained `gemini`
 * (≤0.50). Both eras share the SAME store — since the Antigravity rebrand
 * (gemini-cli 0.7x) conversations live in `~/.gemini/antigravity-cli/`, and
 * `agy` keeps writing there, so pre-migration history scans unchanged:
 *
 *   brain/<conversationId>/.system_generated/logs/transcript.jsonl   ← scanned
 *   brain/<conversationId>/.system_generated/logs/transcript_full.jsonl
 *   history.jsonl                         conversationId → workspace (real cwd)
 *
 * Transcript lines are steps: `USER_INPUT` (prompt wrapped in <USER_REQUEST>
 * tags), `PLANNER_RESPONSE` (model turn: prose in `content`, `tool_calls`,
 * token counters), `GENERIC` (tool output dumps) and `ERROR_MESSAGE`.
 *
 * Validated against a real 0.74.1 (gemini-cli) store AND a real agy-written
 * store — identical step layout. Launching prefers `agy`, falls back to the
 * legacy `gemini`. Resume: `agy --conversation <id>` reopens a conversation by
 * id (the brain dir name), so sessions are resumable iff agy is on PATH; the
 * legacy `gemini --resume` only indexes the pre-Antigravity session store, so
 * without agy sessions stay list/search/preview only.
 */
import { createReadStream, existsSync } from 'fs'
import { readFile, stat } from 'fs/promises'
import { createInterface } from 'readline'
import { basename, dirname, join } from 'path'
import { homedir } from 'os'
import { emptyBucket, summarizeUsage, type ModelUsageBucket } from '../lib/pricing'
import { binOnPath } from './bin'
import type { ParsedResult, ParsedSession, ResumeSpec, SessionAdapter, TranscriptMessage } from './types'

const MAX_PROMPT_LEN = 200
/** Upper bound on the per-session search blob (chars). Keeps the index small. */
const MAX_SEARCH_LEN = 16000

/** Store root (the brain/ dir). Env override so the selftest can use fixtures. */
function geminiRoot(): string {
  return process.env.COGPIT_GEMINI_ROOT || join(homedir(), '.gemini', 'antigravity-cli', 'brain')
}

/** Only agy can reopen a stored conversation (`--conversation <id>`). */
function hasAgy(): boolean {
  return binOnPath('agy')
}

/** Preferred launcher: `agy`, with the legacy npm `gemini` as fallback. */
function launchBin(): 'agy' | 'gemini' | null {
  if (hasAgy()) return 'agy'
  if (binOnPath('gemini')) return 'gemini'
  return null
}

function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v ? v : null
}

/** A step line of transcript.jsonl (only the fields we read). */
interface Step {
  source?: unknown
  type?: unknown
  created_at?: unknown
  content?: unknown
  model?: unknown
  input_tokens?: unknown
  cache_read_tokens?: unknown
  output_tokens?: unknown
  error?: unknown
  tool_calls?: unknown
}

/** The prompt as typed, without the <USER_REQUEST> wrapper and the metadata
 *  blocks (<ADDITIONAL_METADATA>, <USER_SETTINGS_CHANGE>…) appended by the CLI. */
function extractUserRequest(content: string): string {
  const m = /<USER_REQUEST>\r?\n?([\s\S]*?)\r?\n?<\/USER_REQUEST>/.exec(content)
  return (m ? m[1] : content).trim()
}

/**
 * conversationId → workspace map, read from history.jsonl next to brain/.
 * Cached by mtime: the scan parses every conversation in a burst and the file
 * only grows when the user prompts.
 */
let cwdCache: { mtimeMs: number; map: Map<string, string> } | null = null
async function conversationCwds(): Promise<Map<string, string>> {
  const file = join(dirname(geminiRoot()), 'history.jsonl')
  let mtimeMs: number
  try {
    mtimeMs = (await stat(file)).mtimeMs
  } catch {
    return new Map()
  }
  if (cwdCache && cwdCache.mtimeMs === mtimeMs) return cwdCache.map
  const map = new Map<string, string>()
  try {
    for (const line of (await readFile(file, 'utf8')).split('\n')) {
      if (!line.trim()) continue
      try {
        const e = JSON.parse(line) as Record<string, unknown>
        const id = str(e.conversationId)
        const ws = str(e.workspace)
        if (id && ws) map.set(id, ws)
      } catch {
        /* skip malformed line */
      }
    }
  } catch {
    return new Map()
  }
  cwdCache = { mtimeMs, map }
  return map
}

/** Walk transcript.jsonl, invoking cb per parsed step. Stops when cb returns false. */
async function walkSteps(filePath: string, cb: (s: Step) => boolean | void): Promise<void> {
  const rl = createInterface({
    input: createReadStream(filePath, { encoding: 'utf8' }),
    crlfDelay: Infinity
  })
  try {
    for await (const line of rl) {
      if (!line.trim()) continue
      let s: Step
      try {
        s = JSON.parse(line) as Step
      } catch {
        continue
      }
      if (cb(s) === false) break
    }
  } finally {
    rl.close()
  }
}

async function parse(filePath: string, projectDir: string): Promise<ParsedResult> {
  const st = await stat(filePath)
  let firstPrompt: string | null = null
  let messageCount = 0
  let createdAt: string | null = null
  let updatedAt: string | null = null
  const searchParts: string[] = []
  let searchLen = 0
  const usageByModel = new Map<string, ModelUsageBucket>()

  const pushSearch = (text: string): void => {
    if (searchLen >= MAX_SEARCH_LEN) return
    const chunk = text.slice(0, MAX_SEARCH_LEN - searchLen)
    searchParts.push(chunk)
    searchLen += chunk.length
  }

  await walkSteps(filePath, (s) => {
    const at = str(s.created_at)
    if (at) {
      if (!createdAt) createdAt = at
      updatedAt = at
    }
    if (s.type === 'USER_INPUT') {
      const text = extractUserRequest(str(s.content) ?? '')
      if (text) {
        messageCount++
        if (!firstPrompt) firstPrompt = text.slice(0, MAX_PROMPT_LEN)
        pushSearch(text)
      }
    } else if (s.type === 'PLANNER_RESPONSE') {
      messageCount++
      const prose = str(s.content)
      if (prose) pushSearch(prose)
      const model = str(s.model) ?? 'gemini'
      let b = usageByModel.get(model)
      if (!b) {
        b = emptyBucket()
        usageByModel.set(model, b)
      }
      b.inputTokens += num(s.input_tokens)
      b.outputTokens += num(s.output_tokens)
      b.cacheReadTokens += num(s.cache_read_tokens)
    }
    // GENERIC = tool output dumps, ERROR_MESSAGE = transport errors — neither
    // counts as a message nor feeds search.
  })

  // The conversation dir name IS the conversation id; the real cwd comes from
  // the prompt history (the transcript itself never names the workspace).
  const cwd = (await conversationCwds()).get(projectDir) ?? null

  const session: ParsedSession = {
    id: projectDir,
    filePath,
    projectDir,
    cwd,
    projectName: cwd ? basename(cwd) : `Gemini · ${projectDir.slice(0, 8)}`,
    title: firstPrompt ?? `Gemini ${projectDir.slice(0, 8)}`,
    titleSource: firstPrompt ? 'firstMessage' : 'none',
    gitBranch: null,
    version: null,
    messageCount,
    createdAt,
    updatedAt: updatedAt ?? new Date(st.mtimeMs).toISOString(),
    sizeBytes: st.size,
    isAgent: false,
    // `agy --conversation <id>` reopens any stored conversation; the legacy
    // `gemini` can't (its --resume only indexes the pre-Antigravity store).
    // Like codex, this is cached with the parse — CACHE_VERSION guards it.
    resumable: hasAgy(),
    firstPrompt,
    usage: summarizeUsage(usageByModel)
  }
  return { session, searchText: searchParts.join(' ').toLowerCase() }
}

async function readTranscript(filePath: string, maxMessages = 2000): Promise<TranscriptMessage[]> {
  const messages: TranscriptMessage[] = []
  await walkSteps(filePath, (s) => {
    if (messages.length >= maxMessages) return false
    const at = str(s.created_at)
    if (s.type === 'USER_INPUT') {
      const text = extractUserRequest(str(s.content) ?? '')
      if (text) messages.push({ role: 'user', text, timestamp: at, tools: [] })
    } else if (s.type === 'PLANNER_RESPONSE') {
      const text = (str(s.content) ?? '').trim()
      const tools: string[] = []
      if (Array.isArray(s.tool_calls)) {
        for (const c of s.tool_calls) {
          const name = str((c as Record<string, unknown>)?.name)
          if (name) tools.push(name)
        }
      }
      if (text || tools.length > 0) messages.push({ role: 'assistant', text, timestamp: at, tools })
    } else if (s.type === 'ERROR_MESSAGE') {
      const err = str(s.error)
      if (err) messages.push({ role: 'system', text: `⚠ ${err}`, timestamp: at, tools: [] })
    }
    return true
  })
  return messages
}

function resumeSpec(session: ParsedSession): ResumeSpec {
  const cwd = session.cwd || process.cwd()
  if (hasAgy()) {
    // The conversation id is the brain dir name (= session.id).
    return {
      command: 'agy',
      args: ['--conversation', session.id],
      cwd,
      display: `agy --conversation ${session.id}`
    }
  }
  // Legacy gemini can't reopen the conversation (resumable is false then, so
  // the UI never offers this) — kept honest as “fresh session, same workspace”.
  return { command: 'gemini', args: [], cwd, display: 'gemini' }
}

function newSessionSpec(cwd: string): ResumeSpec {
  const bin = launchBin() ?? 'agy'
  return { command: bin, args: [], cwd, display: bin }
}

export const geminiAdapter: SessionAdapter = {
  // Stable id — session metas/customisations reference it; survives the rebrand.
  id: 'gemini-cli',
  label: 'Antigravity (Gemini)',
  kind: 'scanner',
  // Only light up once the CLI has actually written its store.
  available: () => existsSync(geminiRoot()),
  canLaunch: () => launchBin() !== null,
  rootDir: geminiRoot,
  // One transcript.jsonl per conversation; transcript_full.jsonl (raw request
  // dumps) and everything else in the tree must not match.
  isSessionFile: (fileName) => fileName === 'transcript.jsonl',
  parse,
  readTranscript,
  resumeSpec,
  newSessionSpec
}
