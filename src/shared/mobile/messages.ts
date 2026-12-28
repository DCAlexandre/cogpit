/**
 * The mobile <-> PC application protocol, carried INSIDE the encrypted channel
 * (every ServerMsg/ClientMsg is JSON, sealed by SecureChannel before it hits the
 * wire). Shared contract — keep in sync with apps/mobile/src/protocol/messages.ts
 */
import type { ProjectSummary, SessionSummary, Stats, TranscriptMessage } from '../types'

export interface ScanPayload {
  sessions: SessionSummary[]
  projects: ProjectSummary[]
  stats: Stats
  generatedAt: string
}

/** A file attached from the phone (image, screenshot, document…). */
export interface Attachment {
  name: string
  /** MIME type as reported by the phone, e.g. "image/png" (best-effort). */
  mime: string
  /** base64-encoded file bytes (no `data:` prefix). */
  dataB64: string
}

/**
 * How tool permissions are handled while the phone drives a session:
 *  - 'auto'   → Claude Code's own `auto` permission mode: a classifier approves
 *               or denies each call honouring the project/user settings
 *               (`.claude/settings*.json`, project over user — like the desktop),
 *               and only the genuinely-ambiguous / destructive calls still prompt
 *               the phone. The default — no more tapping "Allow" fifteen times.
 *  - 'manual' → the SDK `default` mode: anything not already allowed by settings
 *               prompts the phone with an Allow / Deny card.
 */
export type ChatMode = 'auto' | 'manual'

/** One step of Claude's live activity during a turn (tool call or thinking),
 *  streamed so the phone can show "what it's doing" instead of a dumb spinner. */
export interface ActivityStep {
  /** monotonically increasing index within the current turn */
  seq: number
  kind: 'thinking' | 'tool' | 'text'
  /** short human label, e.g. "Read package.json" or "Réflexion…" */
  label: string
  /** tool name when kind === 'tool' */
  tool?: string
  /** optional one-line detail (bash command, file path, grep pattern…) */
  detail?: string
}

/** Phone -> PC. */
export type ClientMsg =
  | { t: 'scan' }
  | { t: 'transcript'; file: string }
  | { t: 'subscribe'; file: string }
  | { t: 'unsubscribe' }
  // interaction (best-effort, Agent SDK). `attachments` are written to a temp
  // folder on the PC and their paths handed to Claude (which reads images/files).
  // `mode` picks the permission behaviour (defaults to 'auto'); `model` overrides
  // the model for this turn (null/undefined = the session's default model).
  // NEW CONVERSATION: omit `file`/`sessionId` and set `cwd` — the PC starts a
  // fresh session there and answers with 'started' once its id/file are known.
  // `connector: 'ollama'` starts a MANAGED conversation instead (`model` is then
  // the Ollama model); sends on an existing managed session route by `file`.
  | {
      t: 'send'
      file?: string
      sessionId?: string
      cwd: string | null
      text: string
      attachments?: Attachment[]
      mode?: ChatMode
      model?: string | null
      connector?: string
      // Universal conversations only: switch the answering engine for this and
      // later turns; `retry` re-runs the LAST user turn (failover accept).
      engineOverride?: 'claude-code' | 'ollama'
      retry?: boolean
    }
  | { t: 'ollama-models' }
  // customise a session WITHOUT touching its transcript (persisted in the PC's
  // userData, exactly like the desktop): rename (null/'' clears the custom
  // title), pin, favorite. The PC replies 'sessions-changed' to every phone and
  // refreshes the desktop list.
  | { t: 'session-update'; id: string; patch: { title?: string | null; pinned?: boolean; favorite?: boolean } }
  // full-text search over the PC's content index. Only matching session IDS
  // travel back — the indexed text itself never leaves the main process.
  | { t: 'search'; query: string }
  | { t: 'permission'; id: string; allow: boolean }
  | { t: 'interrupt' }

/** A streamed interaction event (Agent SDK), kept loose on purpose. */
export interface AgentEvent {
  kind: 'assistant' | 'tool' | 'result' | 'status' | 'error'
  text?: string
  tool?: string
  final?: boolean
}

/** PC -> phone. */
export type ServerMsg =
  | { t: 'hello'; host: string; adapter: string; interactive: boolean }
  | { t: 'scan'; data: ScanPayload }
  | { t: 'transcript'; file: string; messages: TranscriptMessage[] }
  | { t: 'append'; file: string; message: TranscriptMessage }
  | { t: 'sessions-changed' }
  | { t: 'error'; message: string }
  // interaction
  | { t: 'event'; event: AgentEvent }
  // a phone-initiated NEW conversation got its identity (SDK init / managed
  // store): the phone binds its chat to the session and subscribes to `file`.
  | { t: 'started'; sessionId: string; file: string; cwd: string }
  // models served by the configured Ollama endpoint (empty when unreachable);
  // `infos` adds pickable details (param size, family) — optional so an older
  // phone keeps working against `models` alone.
  | { t: 'ollama-models'; models: string[]; infos?: { name: string; paramSize: string | null; family: string | null }[] }
  // ids of sessions whose conversation text contains `query` (echoed so the
  // phone can drop stale answers while typing)
  | { t: 'search'; query: string; ids: string[] }
  // a universal conversation's engine hit a limit — propose `next` (one tap)
  | { t: 'limit'; engine: 'claude-code' | 'ollama'; next: 'claude-code' | 'ollama' }
  // a live-activity step for the turn in flight on `file` (tool call / thinking)
  | { t: 'activity'; file: string; step: ActivityStep }
  // `title`/`detail` are human-readable prompt text from the SDK when available
  // (e.g. "Claude wants to read foo.txt"); `tool`/`input` are kept for fallback.
  | { t: 'permission'; id: string; tool: string; input: unknown; title?: string; detail?: string }
  | { t: 'busy'; busy: boolean }
  // control handoff: 'mobile' = this phone took the session over (desktop tab
  // paused); 'desktop' = the PC reclaimed it (phone goes read-only until it
  // sends again, which takes control back).
  | { t: 'control'; file: string; controlledBy: 'mobile' | 'desktop' }
  // ids of sessions currently open in the desktop dock, so the phone can list
  // them first ("running on the PC") for quick takeover. Pushed on connect and
  // whenever the dock changes.
  | { t: 'live'; sessionIds: string[] }
