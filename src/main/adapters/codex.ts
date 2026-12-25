/**
 * Codex CLI adapter (OpenAI). Validated against a real 0.180.0 store.
 *
 * Rollouts live at `~/.codex/sessions/YYYY/MM/DD/rollout-<ts>-<uuid>.jsonl`:
 * one JSON line per event — `session_meta` (id, cwd, cli_version, start time),
 * `response_item` payloads (`message` with role developer/user/assistant,
 * `custom_tool_call` / `function_call`, `reasoning`…) and `event_msg` payloads
 * (`token_count` carries a CUMULATIVE `total_token_usage` — the last one wins).
 *
 * The date-based tree means the scan's `projectDir` is just a year — grouping
 * works anyway because the real `cwd` comes from `session_meta`.
 *
 * Resume is `codex resume <session-id>`, offered only when the `codex` binary
 * is actually on PATH (the store can exist without it — e.g. sessions created
 * by an IDE extension's bundled binary).
 */
import { createReadStream, existsSync } from 'fs'
import { createInterface } from 'readline'
import { stat } from 'fs/promises'
import { basename, delimiter, join } from 'path'
import { homedir } from 'os'
import { emptyBucket, summarizeUsage, type ModelUsageBucket } from '../lib/pricing'
import type { ParsedResult, ParsedSession, ResumeSpec, SessionAdapter, TranscriptMessage } from './types'

const MAX_PROMPT_LEN = 200
/** Upper bound on the per-session search blob (chars). Keeps the index small. */
const MAX_SEARCH_LEN = 16000

/** Store root. Env override so the selftest can point at a fixture tree. */
function codexRoot(): string {
  return process.env.COGPIT_CODEX_ROOT || join(homedir(), '.codex', 'sessions')
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v ? v : null
}

function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0
}

/** CLI user turns the TUI injects around real prompts — not things the user typed. */
const USER_NOISE =
  /^<(environment_context|user_instructions|turn_context|permissions|ide_context|skills_instructions|multi_agent_role|send_user_message_question_reply)\b/

let cliOnPath: boolean | null = null
/** Is the `codex` executable reachable? (COGPIT_CODEX_CLI=0/1 forces it in tests.) */
function hasCodexCli(): boolean {
  const forced = process.env.COGPIT_CODEX_CLI
  if (forced === '0') return false
  if (forced === '1') return true
  if (cliOnPath !== null) return cliOnPath
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.ps1', ''] : ['']
  cliOnPath = (process.env.PATH ?? '')
    .split(delimiter)
    .filter(Boolean)
    .some((dir) => exts.some((ext) => existsSync(join(dir, `codex${ext}`))))
  return cliOnPath
}

/** Text of a message payload: joined input_text/output_text blocks. */
function messageText(payload: Record<string, unknown>): string {
  const content = payload.content
  if (!Array.isArray(content)) return ''
  const texts: string[] = []
  for (const block of content) {
    if (!block || typeof block !== 'object') continue
    const b = block as Record<string, unknown>
    if ((b.type === 'input_text' || b.type === 'output_text') && typeof b.text === 'string') texts.push(b.text)
  }
  return texts.join('\n').trim()
}

interface WalkHandlers {
  meta?(payload: Record<string, unknown>): void
  user?(text: string, timestamp: string | null): void
  assistant?(text: string, timestamp: string | null): void
  toolCall?(name: string): void
  model?(model: string): void
  tokens?(total: Record<string, unknown>): void
  line?(timestamp: string | null): void
}

/** Walk a rollout file, dispatching the events the adapter cares about. */
async function walkRollout(filePath: string, h: WalkHandlers): Promise<void> {
  const rl = createInterface({
    input: createReadStream(filePath, { encoding: 'utf8' }),
    crlfDelay: Infinity
  })
  try {
    for await (const line of rl) {
      if (!line.trim()) continue
      let o: Record<string, unknown>
      try {
        o = JSON.parse(line) as Record<string, unknown>
      } catch {
        continue
      }
      const at = str(o.timestamp)
      h.line?.(at)
      const p = (o.payload ?? {}) as Record<string, unknown>
      if (o.type === 'session_meta') {
        h.meta?.(p)
      } else if (o.type === 'turn_context') {
        const m = str(p.model)
        if (m) h.model?.(m)
      } else if (o.type === 'response_item') {
        if (p.type === 'message' && p.role === 'user') {
          const text = messageText(p)
          if (text && !USER_NOISE.test(text)) h.user?.(text, at)
        } else if (p.type === 'message' && p.role === 'assistant') {
          const text = messageText(p)
          if (text) h.assistant?.(text, at)
        } else if (p.type === 'custom_tool_call' || p.type === 'function_call') {
          const name = str(p.name)
          if (name) h.toolCall?.(name)
        }
      } else if (o.type === 'event_msg' && p.type === 'token_count') {
        const info = p.info as Record<string, unknown> | undefined
        const total = info?.total_token_usage as Record<string, unknown> | undefined
        if (total) h.tokens?.(total)
      }
    }
  } finally {
    rl.close()
  }
}

async function parse(filePath: string, projectDir: string): Promise<ParsedResult> {
  const st = await stat(filePath)
  let id: string | null = null
  let cwd: string | null = null
  let version: string | null = null
  let createdAt: string | null = null
  let updatedAt: string | null = null
  let firstPrompt: string | null = null
  let messageCount = 0
  let model = 'codex'
  let lastTotals: Record<string, unknown> | null = null
  const searchParts: string[] = []
  let searchLen = 0

  const pushSearch = (text: string): void => {
    if (searchLen >= MAX_SEARCH_LEN) return
    const chunk = text.slice(0, MAX_SEARCH_LEN - searchLen)
    searchParts.push(chunk)
    searchLen += chunk.length
  }

  await walkRollout(filePath, {
    line: (at) => {
      if (at) updatedAt = at
    },
    meta: (p) => {
      id = str(p.id) ?? str(p.session_id)
      cwd = str(p.cwd)
      version = str(p.cli_version)
      createdAt = str(p.timestamp)
    },
    user: (text) => {
      messageCount++
      if (!firstPrompt) firstPrompt = text.slice(0, MAX_PROMPT_LEN)
      pushSearch(text)
    },
    assistant: (text) => {
      messageCount++
      pushSearch(text)
    },
    model: (m) => {
      model = m
    },
    tokens: (total) => {
      lastTotals = total
    }
  })

  // token_count totals are cumulative — the last snapshot IS the session total.
  // `cached_input_tokens` is the cached share of `input_tokens` (OpenAI
  // semantics), so fresh input = input − cached.
  const usageByModel = new Map<string, ModelUsageBucket>()
  if (lastTotals) {
    const t = lastTotals as Record<string, unknown>
    const input = num(t.input_tokens)
    const cached = num(t.cached_input_tokens)
    const b = emptyBucket()
    b.inputTokens = Math.max(0, input - cached)
    b.cacheReadTokens = cached
    b.cacheWrite5mTokens = num(t.cache_write_input_tokens)
    b.outputTokens = num(t.output_tokens)
    usageByModel.set(model, b)
  }

  const sid = id ?? basename(filePath).replace(/\.jsonl$/i, '')
  const session: ParsedSession = {
    id: sid,
    filePath,
    projectDir,
    cwd,
    // basename('A:\\') is '' — fall back to the raw path for drive roots.
    projectName: cwd ? basename(cwd) || cwd : `Codex · ${sid.slice(0, 8)}`,
    title: firstPrompt ?? `Codex ${sid.slice(0, 8)}`,
    titleSource: firstPrompt ? 'firstMessage' : 'none',
    gitBranch: null,
    version,
    messageCount,
    createdAt,
    updatedAt: updatedAt ?? new Date(st.mtimeMs).toISOString(),
    sizeBytes: st.size,
    isAgent: false,
    resumable: hasCodexCli(),
    firstPrompt,
    usage: summarizeUsage(usageByModel)
  }
  return { session, searchText: searchParts.join(' ').toLowerCase() }
}

async function readTranscript(filePath: string, maxMessages = 2000): Promise<TranscriptMessage[]> {
  const messages: TranscriptMessage[] = []
  // Tool calls arrive as standalone events between messages — coalesce them
  // onto the next assistant turn (chips next to the answer, like Claude's).
  let pendingTools: string[] = []
  await walkRollout(filePath, {
    user: (text, at) => {
      if (messages.length >= maxMessages) return
      messages.push({ role: 'user', text, timestamp: at, tools: [] })
    },
    assistant: (text, at) => {
      if (messages.length >= maxMessages) return
      messages.push({ role: 'assistant', text, timestamp: at, tools: pendingTools })
      pendingTools = []
    },
    toolCall: (name) => {
      pendingTools.push(name)
    }
  })
  if (pendingTools.length > 0 && messages.length < maxMessages) {
    // Session ended mid-work (or with tool calls after the last answer).
    messages.push({ role: 'assistant', text: '', timestamp: null, tools: pendingTools })
  }
  return messages
}

function resumeSpec(session: ParsedSession): ResumeSpec {
  const cwd = session.cwd || process.cwd()
  return {
    command: 'codex',
    args: ['resume', session.id],
    cwd,
    display: `codex resume ${session.id}`
  }
}

function newSessionSpec(cwd: string): ResumeSpec {
  return { command: 'codex', args: [], cwd, display: 'codex' }
}

export const codexAdapter: SessionAdapter = {
  id: 'codex-cli',
  label: 'Codex CLI',
  kind: 'scanner',
  // Only light up once the CLI has actually written its store.
  available: () => existsSync(codexRoot()),
  rootDir: codexRoot,
  isSessionFile: (fileName) => /^rollout-.*\.jsonl$/i.test(fileName),
  parse,
  readTranscript,
  resumeSpec,
  newSessionSpec
}
