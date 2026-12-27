/** Human hint for a local model, derived from its name/parameter size — shown
 *  under the model name in the pickers ("what is this one good for?"). */
export function ollamaHintKey(m: { name: string; paramSize: string | null }): string {
  if (/code|coder/i.test(m.name)) return 'ollamahint.code'
  const b = m.paramSize ? parseFloat(m.paramSize) : NaN
  if (!Number.isFinite(b)) return 'ollamahint.unknown'
  if (b < 7) return 'ollamahint.small'
  if (b <= 20) return 'ollamahint.medium'
  return 'ollamahint.large'
}

export function ollamaHint(t: (k: string) => string, m: { name: string; paramSize: string | null }): string {
  const label = t(ollamaHintKey(m))
  return m.paramSize ? `${m.paramSize} · ${label}` : label
}
