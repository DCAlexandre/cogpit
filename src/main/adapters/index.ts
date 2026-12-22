/**
 * Connector registry. Cogpit talks to agent CLIs through `SessionAdapter`s; this
 * is the single list the scan, IPC layer and UI read. Adding support for another
 * CLI (Codex, Gemini) or a managed local model (Ollama) = append its adapter here
 * — nothing else hardcodes a specific connector.
 */
import type { ConnectorKind, SessionAdapter } from './types'
import { claudeCodeAdapter } from './claudeCode'
import { geminiAdapter } from './gemini'

/** Every connector Cogpit knows about, in display/priority order. */
export const CONNECTORS: SessionAdapter[] = [claudeCodeAdapter, geminiAdapter]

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
