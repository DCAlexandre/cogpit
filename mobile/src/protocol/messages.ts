/** MIRROR of src/shared/mobile/messages.ts — keep in sync. */
import type { ProjectSummary, SessionSummary, Stats, TranscriptMessage } from './types'

export interface ScanPayload {
  sessions: SessionSummary[]
  projects: ProjectSummary[]
  stats: Stats
  generatedAt: string
}

export interface Attachment {
  name: string
  mime: string
  /** base64-encoded file bytes (no `data:` prefix). */
  dataB64: string
}

/** 'auto' = Claude Code's auto permission mode (settings-aware, rarely prompts);
 *  'manual' = ask the phone before every not-pre-approved tool. */
export type ChatMode = 'auto' | 'manual'

/** One step of Claude's live activity during a turn (tool call or thinking). */
export interface ActivityStep {
  seq: number
  kind: 'thinking' | 'tool' | 'text'
  label: string
  tool?: string
  detail?: string
}

export type ClientMsg =
  | { t: 'scan' }
  | { t: 'transcript'; file: string }
  | { t: 'subscribe'; file: string }
  | { t: 'unsubscribe' }
  // Omit `file`/`sessionId` with a `cwd` to start a NEW conversation there —
  // the PC answers with 'started' once the fresh session's identity is known.
  // `connector: 'ollama'` starts a MANAGED conversation (`model` = Ollama model).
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
      // Universal conversations only: engine switch + failover retry.
      engineOverride?: 'claude-code' | 'ollama'
      retry?: boolean
    }
  | { t: 'ollama-models' }
  // rename (null/'' clears the custom title) / pin / favorite — persisted on
  // the PC in userData; the PC answers 'sessions-changed'.
  | { t: 'session-update'; id: string; patch: { title?: string | null; pinned?: boolean; favorite?: boolean } }
  // full-text search on the PC's content index (answers with matching ids)
  | { t: 'search'; query: string }
  | { t: 'permission'; id: string; allow: boolean }
  | { t: 'interrupt' }

export interface AgentEvent {
  kind: 'assistant' | 'tool' | 'result' | 'status' | 'error'
  text?: string
  tool?: string
  final?: boolean
}

export type ServerMsg =
  | { t: 'hello'; host: string; adapter: string; interactive: boolean }
  | { t: 'scan'; data: ScanPayload }
  | { t: 'transcript'; file: string; messages: TranscriptMessage[] }
  | { t: 'append'; file: string; message: TranscriptMessage }
  | { t: 'sessions-changed' }
  | { t: 'error'; message: string }
  | { t: 'event'; event: AgentEvent }
  | { t: 'started'; sessionId: string; file: string; cwd: string }
  // `infos` (param size, family) is optional — older desktops send names only
  | { t: 'ollama-models'; models: string[]; infos?: { name: string; paramSize: string | null; family: string | null }[] }
  | { t: 'search'; query: string; ids: string[] }
  // a universal conversation's engine hit a limit — propose `next` (one tap)
  | { t: 'limit'; engine: 'claude-code' | 'ollama'; next: 'claude-code' | 'ollama' }
  | { t: 'activity'; file: string; step: ActivityStep }
  | { t: 'permission'; id: string; tool: string; input: unknown; title?: string; detail?: string }
  | { t: 'busy'; busy: boolean }
  | { t: 'control'; file: string; controlledBy: 'mobile' | 'desktop' }
  | { t: 'live'; sessionIds: string[] }
