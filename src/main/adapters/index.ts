/**
 * Connector registry. Cogpit talks to agent CLIs through `SessionAdapter`s; this
 * is the single list the scan, IPC layer and UI read. Adding support for another
 * CLI (Codex, Gemini) or a managed local model (Ollama) = append its adapter here
 * — nothing else hardcodes a specific connector.
 */
import { resolve } from 'path'
import type { ConnectorKind, SessionAdapter, TranscriptMessage } from './types'
import { claudeCodeAdapter } from './claudeCode'
import { geminiAdapter } from './gemini'
import { codexAdapter } from './codex'
import { ollamaAdapter } from './ollama'

/** Every connector Cogpit knows about, in display/priority order. */
export const CONNECTORS: SessionAdapter[] = [claudeCodeAdapter, geminiAdapter, codexAdapter, ollamaAdapter]

/** Connector metadata safe to send across IPC (no functions). */
export interface ConnectorInfo {
  id: string
  label: string
  kind: ConnectorKind
  available: boolean
}

export function connectorInfos(): ConnectorInfo[] {
  return CONNECTORS.map((c) => ({ id: c.id, label: c.label, kind: c.kind, available: c.available() }))
}

/** Connectors usable on this machine right now (scanned + offered in the UI). */
export function availableConnectors(): SessionAdapter[] {
  return CONNECTORS.filter((c) => c.available())
}

export function connectorById(id: string | undefined): SessionAdapter | undefined {
  return id ? CONNECTORS.find((c) => c.id === id) : undefined
}

/** The connector used when a target doesn't name one (keeps single-connector
 *  behaviour identical). Prefers the first available, else the first registered. */
export function defaultConnector(): SessionAdapter {
  return availableConnectors()[0] ?? CONNECTORS[0]
}

/** Case/separator-insensitive "is `path` inside `root`" for Windows + POSIX. */
function isUnder(path: string, root: string): boolean {
  const p = resolve(path).toLowerCase()
  const r = resolve(root).toLowerCase()
  return p === r || p.startsWith(r.endsWith('\\') || r.endsWith('/') ? r : r + '\\') || p.startsWith(r + '/')
}

/** The connector whose store contains the given file. Paths outside every known
 *  root (e.g. previews of trashed files) fall back to Claude Code — the only
 *  connector whose files ever reach the trash. */
export function adapterForPath(filePath: string): SessionAdapter {
  for (const c of CONNECTORS) {
    try {
      if (isUnder(filePath, c.rootDir())) return c
    } catch {
      /* a connector with an unresolvable root can't own the file */
    }
  }
  return claudeCodeAdapter
}

/** Read a transcript through the connector that owns the file — each CLI has
 *  its own on-disk format, so the reader must be the adapter's. */
export function readTranscriptFor(filePath: string, maxMessages?: number): Promise<TranscriptMessage[]> {
  return adapterForPath(filePath).readTranscript(filePath, maxMessages)
}
