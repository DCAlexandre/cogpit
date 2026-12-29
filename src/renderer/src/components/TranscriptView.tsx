import { useEffect, useMemo, useRef, useState } from 'react'
import { Loader2, Pin, Terminal as TerminalIcon, User, Wrench } from 'lucide-react'
import type { MessagePin, TranscriptMessage } from '@shared/types'
import { Badge } from './ui/badge'
import { Markdown } from './Markdown'
import { cn } from '@/lib/utils'
import { useT } from '@/lib/i18n'
import { makePin, resolvePinIndex } from '@/lib/pins'

export function TranscriptView({
  filePath,
  sessionId,
  assistantLabel
}: {
  filePath: string
  /** Enables message pinning (#73) — pins are keyed by session id in userData. */
  sessionId?: string
  /** Role label for assistant turns — the owning connector's name (default Assistant). */
  assistantLabel?: string
}): JSX.Element {
  const t = useT()
  const [messages, setMessages] = useState<TranscriptMessage[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pins, setPins] = useState<MessagePin[]>([])
  const [flash, setFlash] = useState<number>(-1)
  const rowRefs = useRef<(HTMLDivElement | null)[]>([])
  const flashTimer = useRef<number | undefined>(undefined)

  const pinsApi = sessionId ? window.api.pins : undefined

  useEffect(() => {
    let active = true
    setMessages(null)
    setError(null)
    window.api
      .transcript(filePath)
      .then((m) => active && setMessages(m))
      .catch((e) => active && setError(String(e)))
    return () => {
      active = false
    }
  }, [filePath])

  useEffect(() => {
    let active = true
    setPins([])
    setFlash(-1)
    if (sessionId) void window.api.pins?.list(sessionId).then((p) => active && setPins(p))
    return () => {
      active = false
    }
  }, [sessionId])

  /** pin → its CURRENT index in the rendered list (-1 = stale), recomputed when
   *  either side changes so pins survive the conversation growing. */
  const resolved = useMemo(
    () => pins.map((p) => (messages ? resolvePinIndex(p, messages) : -1)),
    [pins, messages]
  )
  const pinnedAt = useMemo(() => new Map(resolved.map((idx, k) => [idx, pins[k]])), [resolved, pins])

  const toggle = (i: number, m: TranscriptMessage): void => {
    if (!sessionId || !pinsApi) return
    // Removing must reuse the STORED pin (its anchor may carry an older index).
    const pin = pinnedAt.get(i) ?? makePin(i, m)
    void pinsApi.toggle(sessionId, pin).then(setPins)
  }

  const jumpTo = (k: number): void => {
    const idx = resolved[k]
    const el = idx >= 0 ? rowRefs.current[idx] : null
    if (!el) return
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    el.scrollIntoView({ block: 'center', behavior: reduced ? 'auto' : 'smooth' })
    setFlash(idx)
    window.clearTimeout(flashTimer.current)
    flashTimer.current = window.setTimeout(() => setFlash(-1), 1600)
  }

  if (error) return <div className="p-6 text-sm text-destructive">{t('transcript.readError', { error })}</div>
  if (!messages) {
    return (
      <div className="flex h-full items-center justify-center text-muted-foreground">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" /> {t('transcript.loading')}
      </div>
    )
  }
  if (messages.length === 0) {
    return <div className="p-6 text-sm text-muted-foreground">{t('transcript.empty')}</div>
  }

  return (
    <div className="space-y-3 p-4">
      {pins.length > 0 && (
        <div data-testid="pins-strip" className="rounded-md border border-border bg-background/60 px-3 py-2">
          <div className="hud-label mb-1.5 flex items-center gap-1.5">
            <Pin className="h-3 w-3" /> {t('pins.show', { count: pins.length })}
          </div>
          <ul className="space-y-0.5">
            {pins.map((p, k) => {
              const ok = resolved[k] >= 0
              return (
                <li key={p.anchor}>
                  <button
                    type="button"
                    data-testid="pin-item"
                    disabled={!ok}
                    title={ok ? t('pins.jump') : t('pins.stale')}
                    onClick={() => jumpTo(k)}
                    className={cn(
                      'flex w-full items-baseline gap-2 rounded px-1.5 py-0.5 text-left text-xs',
                      ok
                        ? 'text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring'
                        : 'cursor-default text-muted-foreground opacity-60'
                    )}
                  >
                    <span className="shrink-0 uppercase tracking-wide text-muted-foreground">
                      {p.role === 'user' ? t('transcript.roleUser') : assistantLabel ?? t('transcript.roleAssistant')}
                    </span>
                    <span className="truncate">{p.excerpt}</span>
                  </button>
                </li>
              )
            })}
          </ul>
        </div>
      )}
      {messages.map((m, i) => (
        <div
          key={i}
          ref={(el) => (rowRefs.current[i] = el)}
          className={cn(
            'group rounded-md border p-3 text-sm transition-shadow',
            m.role === 'user' ? 'border-brass/30 bg-brass/5' : 'border-border bg-card',
            flash === i && 'ring-2 ring-ring'
          )}
        >
          <div className="mb-1.5 flex items-center gap-2 text-xs text-muted-foreground">
            {m.role === 'user' ? (
              <User className="h-3.5 w-3.5 text-brass" />
            ) : (
              <TerminalIcon className="h-3.5 w-3.5 text-patina" />
            )}
            <span className="font-medium uppercase tracking-wide">
              {m.role === 'user' ? t('transcript.roleUser') : assistantLabel ?? t('transcript.roleAssistant')}
            </span>
            {pinsApi && (
              <button
                type="button"
                data-testid="pin-msg"
                title={pinnedAt.has(i) ? t('pins.unpin') : t('pins.pin')}
                aria-label={pinnedAt.has(i) ? t('pins.unpin') : t('pins.pin')}
                aria-pressed={pinnedAt.has(i)}
                onClick={() => toggle(i, m)}
                className={cn(
                  'ml-auto rounded p-0.5 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
                  pinnedAt.has(i)
                    ? 'text-brass opacity-100'
                    : 'opacity-0 hover:text-foreground group-hover:opacity-60 group-hover:hover:opacity-100'
                )}
              >
                <Pin className={cn('h-3.5 w-3.5', pinnedAt.has(i) && 'fill-brass')} />
              </button>
            )}
          </div>
          {m.text && <Markdown text={m.text} />}
          {m.tools.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {m.tools.map((tool, j) => (
                <Badge key={j} variant="accent">
                  <Wrench className="h-3 w-3" /> {tool}
                </Badge>
              ))}
            </div>
          )}
        </div>
      ))}
    </div>
  )
}
