import { createReadStream } from 'fs'
import { stat } from 'fs/promises'
import { createInterface } from 'readline'
import { basename } from 'path'
import { claudeProjectsDir, projectNameFromCwd } from '../lib/claudePaths'
import { binOnPath } from './bin'
import { emptyBucket, summarizeUsage, type ModelUsageBucket } from '../lib/pricing'
import type {
  ParsedResult,
  ParsedSession,
  ResumeSpec,
  SessionAdapter,
  TitleSource,
  TranscriptMessage
} from './types'

const MAX_PROMPT_LEN = 200
/** Upper bound on the per-session search blob (chars). Keeps the index small. */
const MAX_SEARCH_LEN = 16000

function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0
}

/** Fold one assistant message's `usage` object into its model's running tally.
 *  Reads only the top-level counters (not the `iterations[]` mirror, which would
 *  double-count), and splits cache writes by TTL when the breakdown is present.
 *  One API response is written as SEVERAL jsonl lines (one per content block),
 *  each repeating the same `message.id` and the same usage object — measured at
 *  2–2.5× overcount on real stores — so a given id is only counted once. */
function accumulateUsage(
  byModel: Map<string, ModelUsageBucket>,
  seenIds: Set<string>,
  msg: Record<string, unknown>
): void {
  const usage = msg.usage as Record<string, unknown> | undefined
  if (!usage) return
  const id = typeof msg.id === 'string' ? msg.id : null
  if (id) {
    if (seenIds.has(id)) return
    seenIds.add(id)
  }
  const model = typeof msg.model === 'string' && msg.model ? msg.model : 'unknown'
  let b = byModel.get(model)
  if (!b) {
    b = emptyBucket()
    byModel.set(model, b)
  }
  b.inputTokens += num(usage.input_tokens)
  b.outputTokens += num(usage.output_tokens)
  b.cacheReadTokens += num(usage.cache_read_input_tokens)
  const cc = usage.cache_creation as Record<string, unknown> | undefined
  if (cc && typeof cc === 'object') {
    b.cacheWrite5mTokens += num(cc.ephemeral_5m_input_tokens)
    b.cacheWrite1hTokens += num(cc.ephemeral_1h_input_tokens)
  } else {
    // No TTL split — treat the whole cache write as a 5-minute entry.
    b.cacheWrite5mTokens += num(usage.cache_creation_input_tokens)
  }
}

function extractText(content: unknown): string | null {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    const texts: string[] = []
    for (const block of content) {
      if (block && typeof block === 'object') {
        const b = block as Record<string, unknown>
        if (b.type === 'text' && typeof b.text === 'string') texts.push(b.text)
      }
    }
    if (texts.length) return texts.join('\n')
  }
  return null
}

/**
 * Stream a session file and distil just the metadata we display. We read the
 * whole file (titles/summaries can appear late and we need the last timestamp +
 * a message count), but line-by-line so memory stays flat on multi-MB sessions.
 */
async function parse(filePath: string, projectDir: string): Promise<ParsedResult> {
  const st = await stat(filePath)
  const id = basename(filePath).replace(/\.jsonl$/i, '')
  const isAgent = /^agent-/i.test(basename(filePath))

  let aiTitle: string | null = null
  let summary: string | null = null
  let firstPrompt: string | null = null
  let cwd: string | null = null
  let gitBranch: string | null = null
  let version: string | null = null
  let createdAt: string | null = null
  let updatedAt: string | null = null
  let messageCount = 0
  const searchParts: string[] = []
  let searchLen = 0
  const usageByModel = new Map<string, ModelUsageBucket>()
  const seenUsageIds = new Set<string>()

  const rl = createInterface({
    input: createReadStream(filePath, { encoding: 'utf8' }),
    crlfDelay: Infinity
  })

  try {
    for await (const line of rl) {
      if (!line) continue
      let d: Record<string, unknown>
      try {
        d = JSON.parse(line)
      } catch {
        continue
      }

      const type = d.type as string | undefined

      if (typeof d.aiTitle === 'string' && d.aiTitle.trim()) aiTitle = d.aiTitle.trim()
      if (type === 'summary' && typeof d.summary === 'string' && d.summary.trim()) {
        summary = d.summary.trim()
      }
      // Keep the FIRST cwd: it's the launch dir Claude used to name the project
      // folder, so `claude --resume <id>` run from it finds the session. The cwd
      // can change mid-session (cd into a subdir); using the last one would make
      // resume look in the wrong project folder → "No conversation found".
      if (!cwd && typeof d.cwd === 'string' && d.cwd) cwd = d.cwd
      if (typeof d.gitBranch === 'string' && d.gitBranch) gitBranch = d.gitBranch
      if (typeof d.version === 'string' && d.version) version = d.version

      const ts = typeof d.timestamp === 'string' ? d.timestamp : null
      if (ts) {
        if (!createdAt) createdAt = ts
        updatedAt = ts
      }

      if (type === 'user' || type === 'assistant') {
        messageCount++
        const msg = d.message as Record<string, unknown> | undefined
        const text = msg ? extractText(msg.content) : null
        if (type === 'user' && !firstPrompt && text && !text.startsWith('<')) {
          firstPrompt = text.slice(0, MAX_PROMPT_LEN)
        }
        if (text && searchLen < MAX_SEARCH_LEN) {
          const chunk = text.slice(0, MAX_SEARCH_LEN - searchLen)
          searchParts.push(chunk)
          searchLen += chunk.length
        }
        if (type === 'assistant' && msg) accumulateUsage(usageByModel, seenUsageIds, msg)
      }
    }
  } finally {
    rl.close()
  }

  let title = ''
  let titleSource: TitleSource = 'none'
  if (aiTitle) {
    title = aiTitle
    titleSource = 'aiTitle'
  } else if (summary) {
    title = summary
    titleSource = 'summary'
  } else if (firstPrompt) {
    title = firstPrompt
    titleSource = 'firstMessage'
  } else {
    // Fallback labels live in the main process (no renderer locale here), so they
    // default to English — the app's default language for anything i18n can't reach.
    title = isAgent ? 'Sub-agent' : 'Untitled session'
    titleSource = 'none'
  }

  const session: ParsedSession = {
    id,
    filePath,
    projectDir,
    cwd,
    projectName: projectNameFromCwd(cwd, projectDir),
    title,
    titleSource,
    gitBranch,
    version,
    messageCount,
    createdAt,
    updatedAt: updatedAt ?? new Date(st.mtimeMs).toISOString(),
    sizeBytes: st.size,
    isAgent,
    // Sub-agent transcripts can't be reopened (no `claude --resume agent-*`).
    resumable: !isAgent,
    firstPrompt,
    usage: summarizeUsage(usageByModel)
  }
  return { session, searchText: searchParts.join(' ').toLowerCase() }
}

/**
 * Machine-to-machine content that rides the conversation as `user` turns:
 * harness task notifications, hook/system reminders, slash-command echoes and
 * interrupt markers. Meaningful to the model, pure noise in a human chat view
 * (the markdown renderer strips the XML tags and leaves garbled fragments).
 */
const MACHINE_USER_BLOCK_RE =
  /^\s*(<(task-notification|system-reminder|command-name|command-message|command-args|command-contents|local-command-stdout|local-command-stderr|user-prompt-submit-hook|session-start-hook)\b|\[Request interrupted)/i
/** The SDK's no-op marker when a turn ends without an answer being wanted. */
const NO_RESPONSE_RE = /^\s*No response requested\.?\s*$/

/**
 * Read a session into a lightweight, display-ready transcript: user/assistant
 * turns with their text and the names of any tools the assistant invoked.
 * Capped so an enormous session can't freeze the UI.
 */
async function readTranscript(filePath: string, maxMessages = 2000): Promise<TranscriptMessage[]> {
  const messages: TranscriptMessage[] = []
  const rl = createInterface({
    input: createReadStream(filePath, { encoding: 'utf8' }),
    crlfDelay: Infinity
  })
  try {
    for await (const line of rl) {
      if (!line || messages.length >= maxMessages) continue
      let d: Record<string, unknown>
      try {
        d = JSON.parse(line)
      } catch {
        continue
      }
      const type = d.type as string | undefined
      if (type !== 'user' && type !== 'assistant') continue
      // Lines flagged as meta (e.g. the "local commands" caveat) aren't turns.
      if (d.isMeta === true) continue
      const msg = d.message as Record<string, unknown> | undefined
      if (!msg) continue

      // Per-BLOCK filtering: a user message can mix a machine block (reminder,
      // notification) with the human's actual text in the same turn.
      const keepBlock = (s: string): boolean =>
        type === 'user' ? !MACHINE_USER_BLOCK_RE.test(s) : !NO_RESPONSE_RE.test(s)

      const texts: string[] = []
      const tools: string[] = []
      const content = msg.content
      if (typeof content === 'string') {
        if (keepBlock(content)) texts.push(content)
      } else if (Array.isArray(content)) {
        for (const block of content) {
          if (!block || typeof block !== 'object') continue
          const b = block as Record<string, unknown>
          if (b.type === 'text' && typeof b.text === 'string') {
            if (keepBlock(b.text)) texts.push(b.text)
          } else if (b.type === 'tool_use' && typeof b.name === 'string') tools.push(b.name)
          // tool_result blocks are noise in a chat view — skip them (a turn that is
          // only a tool result then has no text/tools and is dropped below).
        }
      }
      const text = texts.join('\n').trim()
      if (!text && tools.length === 0) continue
      messages.push({
        role: type,
        text,
        timestamp: typeof d.timestamp === 'string' ? d.timestamp : null,
        tools
      })
    }
  } finally {
    rl.close()
  }
  return messages
}

function resumeSpec(session: ParsedSession): ResumeSpec {
  const cwd = session.cwd || process.cwd()
  return {
    command: 'claude',
    args: ['--resume', session.id],
    cwd,
    display: `claude --resume ${session.id}`
  }
}

function newSessionSpec(cwd: string): ResumeSpec {
  return {
    command: 'claude',
    args: [],
    cwd,
    display: 'claude'
  }
}

/** Inject Cogpit's live-state hooks into a `claude ...` launch via `--settings`.
 *  No-op for any command that isn't the `claude` CLI. */
function withHookSettings(displayCommand: string, settingsFile: string): string {
  return /^claude\b/.test(displayCommand)
    ? displayCommand.replace(/^claude\b/, `claude --settings "${settingsFile}"`)
    : displayCommand
}

export const claudeCodeAdapter: SessionAdapter = {
  id: 'claude-code',
  label: 'Claude Code',
  kind: 'scanner',
  // The store dir always resolves; a missing ~/.claude just scans as empty.
  available: () => true,
  canLaunch: () => binOnPath('claude'),
  rootDir: claudeProjectsDir,
  isSessionFile: (fileName) => /\.jsonl$/i.test(fileName),
  parse,
  readTranscript,
  resumeSpec,
  newSessionSpec,
  withHookSettings
}
