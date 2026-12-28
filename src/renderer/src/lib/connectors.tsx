/** Renderer-side connector identity: one icon + short label per connector id,
 *  used on session rows, the panel badge and the new-session picker. Labels for
 *  display come from the main process (ConnectorInfo.label); these are compact
 *  fallbacks for places that only have a connectorId at hand. */
import { Sparkles, Gem, SquareTerminal, Cpu, Shuffle, type LucideIcon } from 'lucide-react'

export const CONNECTOR_META: Record<string, { label: string; Icon: LucideIcon }> = {
  'claude-code': { label: 'Claude', Icon: Sparkles },
  'gemini-cli': { label: 'Gemini', Icon: Gem },
  'codex-cli': { label: 'Codex', Icon: SquareTerminal },
  ollama: { label: 'Ollama', Icon: Cpu },
  // Universal conversations: Cogpit owns the thread, the engine can change.
  'cogpit-chat': { label: 'Multi', Icon: Shuffle }
}

export function connectorMeta(id: string | undefined): { label: string; Icon: LucideIcon } {
  return (id && CONNECTOR_META[id]) || CONNECTOR_META['claude-code']
}

export function ConnectorIcon({ id, className }: { id: string | undefined; className?: string }): JSX.Element {
  const { label, Icon } = connectorMeta(id)
  return <Icon className={className} aria-label={label} />
}
