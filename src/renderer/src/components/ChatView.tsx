import { useCallback, useEffect, useRef, useState } from 'react'
import { Send, Loader2, ShieldQuestion, Square, Zap } from 'lucide-react'
import type { TranscriptMessage, ChatPermissionRequest } from '@shared/types'
import { Button } from './ui/button'
import { Select } from './ui/select'
import { Markdown } from './Markdown'
import { cn } from '@/lib/utils'
import { useT } from '@/lib/i18n'

/** Human name of a universal-chat engine. */
function engineName(e: 'claude-code' | 'ollama'): string {
  return e === 'claude-code' ? 'Claude' : 'Ollama'
}

interface Props {
  sessionId?: string
  filePath?: string
  cwd: string | null
  /** Is this view the visible dock tab? Hidden tabs are display:none, which
   *  resets their scroll — re-activation must land back on the last message. */
  active?: boolean
  /** Owning connector ('cogpit-chat' unlocks the engine switch + failover UI). */
  connectorId?: string
  /** Engine shown in status lines ("Ollama réfléchit…") — defaults to Claude. */
  engineLabel?: string
}

type UniEngine = 'claude-code' | 'ollama'

/**
 * WhatsApp-style view of a running session. The message content is read from the
 * session transcript (re-fetched when the Claude folder changes); sending a message
 * and answering tool-permission prompts go through the Agent SDK driver in the main
 * process. A session shown here has no terminal pty mounted, so there's a single
 * writer and no transcript corruption.
 */
export function ChatView({ sessionId, filePath, cwd, active = true, connectorId, engineLabel }: Props): JSX.Element {
  const t = useT()
  const isUni = connectorId === 'cogpit-chat'
  const [messages, setMessages] = useState<TranscriptMessage[]>([])
  const [pending, setPending] = useState<string[]>([]) // optimistic user echoes
  const [busy, setBusy] = useState(false)
  const [perm, setPerm] = useState<ChatPermissionRequest | null>(null)
  const [draft, setDraft] = useState('')
  // Universal conversations: engine for the NEXT turn (null = store's current)
  // and the pending failover proposal after a limit-shaped failure.
  const [engine, setEngine] = useState<UniEngine | null>(null)
  const [limit, setLimit] = useState<{ engine: UniEngine; next: UniEngine } | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  // Follow the bottom only while the reader is already there — never yank the
  // view down under someone who scrolled up to read (same rule as mobile).
  const atBottomRef = useRef(true)
  // Last served transcript etag: 'sessions:changed' fires for EVERY open chat
  // tab, but most tabs' files haven't changed — the gated read costs a stat
  // then, instead of re-parsing + shipping thousands of messages over IPC.
  const etagRef = useRef<string | null>(null)

  const reload = useCallback(() => {
    if (!filePath) return
    void window.api.transcriptIfChanged(filePath, etagRef.current).then((r) => {
      if (!r) return // unchanged — keep messages AND scroll position untouched
      etagRef.current = r.etag
      // A (re)loaded conversation opens on its latest message.
      atBottomRef.current = true
      setMessages(r.messages)
      setPending([])
    })
  }, [filePath])

  // Switching to another conversation must forget the previous file's etag.
  useEffect(() => {
    etagRef.current = null
    reload()
  }, [reload])
  useEffect(() => window.api.onSessionsChanged(() => reload()), [reload])

  // While a turn streams, poll the gated read directly: library notifications
  // are floored (watcher MIN_GAP) so the reply would otherwise render in ~5 s
  // chunks. Unchanged polls cost a single stat.
  useEffect(() => {
    if (!busy) return
    const id = window.setInterval(() => reload(), 1200)
    return () => window.clearInterval(id)
  }, [busy, reload])

  useEffect(
    () =>
      window.api.onChat?.((e) => {
        if (e.sessionId !== sessionId) return
        if (e.kind === 'busy') setBusy(e.busy)
        else if (e.kind === 'permission') setPerm({ id: e.id, tool: e.tool, input: e.input })
        else if (e.kind === 'limit') setLimit({ engine: e.engine, next: e.next })
        else if (e.kind === 'error')
          setMessages((m) => [...m, { role: 'system', text: `⚠ ${e.text}`, timestamp: null, tools: [] }])
      }),
    [sessionId]
  )

  useEffect(() => {
    const el = scrollRef.current
    if (el && atBottomRef.current) el.scrollTop = el.scrollHeight
  }, [messages, pending, busy, perm])

  // Hidden dock tabs are display:none and lose their scroll position — when the
  // tab comes back, show the end of the conversation, not the top.
  useEffect(() => {
    if (!active) return
    atBottomRef.current = true
    requestAnimationFrame(() => {
      const el = scrollRef.current
      if (el) el.scrollTop = el.scrollHeight
    })
  }, [active])

  if (!sessionId || !filePath) {
    return (
      <div className="flex h-full w-full items-center justify-center p-6 text-center text-sm text-muted-foreground">
        {t('chat.notStarted')}
      </div>
    )
  }

  const send = (): void => {
    const text = draft.trim()
    if (!text || busy) return
    // Sending re-engages follow mode: the user expects to see their message land.
    atBottomRef.current = true
    setPending((p) => [...p, text])
    setDraft('')
    setLimit(null)
    // filePath lets the main process route to the owning engine; `engine` only
    // rides universal conversations (switches the store's engine).
    window.api.chat?.send({ sessionId, cwd, text, filePath, ...(isUni && engine ? { engine } : {}) })
  }
  // Failover accepted: re-run the SAME user turn on the suggested engine (the
  // turn is already in the store — `retry` never duplicates it).
  const continueOn = (next: UniEngine): void => {
    setLimit(null)
    setEngine(next)
    window.api.chat?.send({ sessionId, cwd, text: '', filePath, engine: next, retry: true })
  }
  const answer = (allow: boolean): void => {
    if (!perm) return
    window.api.chat?.permission(perm.id, allow)
    setPerm(null)
  }

  return (
    <div className="flex h-full w-full flex-col bg-background/30">
      <div
        ref={scrollRef}
        data-testid="chat-scroll"
        onScroll={(e) => {
          const el = e.currentTarget
          atBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
        }}
        className="min-h-0 flex-1 space-y-2.5 overflow-y-auto px-4 py-3"
      >
        {messages.length === 0 && pending.length === 0 && (
          <div className="flex h-full items-center justify-center text-sm text-muted-foreground">{t('chat.empty')}</div>
        )}
        {messages.map((m, i) => (
          <Bubble key={i} role={m.role} text={m.text} tools={m.tools} />
        ))}
        {pending.map((text, i) => (
          <Bubble key={`p${i}`} role="user" text={text} tools={[]} pending />
        ))}
        {busy && (
          <div className="flex items-center gap-2 px-1 text-xs text-primary">
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> {t('chat.thinking', { name: engineLabel ?? 'Claude' })}
          </div>
        )}
      </div>

      {limit && (
        <div className="flex items-center gap-3 border-t border-primary/40 bg-primary/10 px-4 py-2.5">
          <Zap className="h-4 w-4 shrink-0 text-primary" />
          <span className="min-w-0 flex-1 truncate text-sm text-foreground">
            {t('chat.limitBanner', { engine: engineName(limit.engine) })}
          </span>
          <Button size="sm" className="shrink-0 gap-1.5" onClick={() => continueOn(limit.next)}>
            {t('chat.continueOn', { name: engineName(limit.next) })}
          </Button>
          <Button size="sm" variant="ghost" className="shrink-0" onClick={() => setLimit(null)} aria-label={t('chat.dismiss')}>
            ✕
          </Button>
        </div>
      )}

      {perm && (
        <div className="border-t border-primary/40 bg-primary/5 px-4 py-3">
          <div className="mb-2 flex items-center gap-2 text-sm text-foreground">
            <ShieldQuestion className="h-4 w-4 text-primary" />
            {t('chat.permissionTitle', { tool: perm.tool })}
          </div>
          <pre className="mb-2 max-h-28 overflow-auto rounded border border-border bg-background/60 p-2 font-mono text-[11px] text-muted-foreground">
            {safeJson(perm.input)}
          </pre>
          <div className="flex gap-2">
            <Button size="sm" className="gap-1.5" onClick={() => answer(true)}>
              {t('chat.allow')}
            </Button>
            <Button size="sm" variant="outline" onClick={() => answer(false)}>
              {t('chat.deny')}
            </Button>
          </div>
        </div>
      )}

      <div className="flex items-end gap-2 border-t border-border bg-background/50 px-3 py-2">
        {isUni && (
          <Select
            value={engine ?? ''}
            onChange={(v) => setEngine((v || null) as UniEngine | null)}
            ariaLabel={t('chat.engine')}
            className="h-[38px] w-[132px] shrink-0 font-mono text-xs"
            options={[
              { value: '', label: t('chat.engineCurrent') },
              { value: 'claude-code', label: 'Claude' },
              { value: 'ollama', label: 'Ollama' }
            ]}
          />
        )}
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              send()
            }
          }}
          placeholder={t('chat.placeholder')}
          rows={1}
          className="max-h-28 min-h-[38px] flex-1 resize-none rounded-md border border-input bg-input/60 px-3 py-2 font-mono text-[13px] text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
        {busy ? (
          <Button
            size="icon"
            variant="outline"
            title={t('chat.interrupt')}
            onClick={() => window.api.chat?.interrupt(sessionId)}
          >
            <Square className="h-4 w-4" />
          </Button>
        ) : (
          <Button size="icon" title={t('chat.send')} disabled={!draft.trim()} onClick={send}>
            <Send className="h-4 w-4" />
          </Button>
        )}
      </div>
    </div>
  )
}

function safeJson(v: unknown): string {
  try {
    return JSON.stringify(v, null, 2)
  } catch {
    return String(v)
  }
}

function Bubble({
  role,
  text,
  tools,
  pending
}: {
  role: string
  text: string
  tools: string[]
  pending?: boolean
}): JSX.Element {
  const isUser = role === 'user'
  const isSystem = role === 'system'
  return (
    <div className={cn('flex', isUser ? 'justify-end' : 'justify-start')}>
      <div
        className={cn(
          'max-w-[82%] rounded-lg px-3 py-2 text-[13px]',
          isSystem
            ? 'border border-destructive/40 bg-destructive/10 text-destructive'
            : isUser
              ? 'bg-primary/15 text-foreground'
              : 'border border-border bg-card text-foreground',
          pending && 'opacity-60'
        )}
      >
        {text && <Markdown text={text} />}
        {tools.length > 0 && (
          <div className="mt-1.5 flex flex-wrap gap-1">
            {tools.map((tool, i) => (
              <span
                key={i}
                className="rounded-sm border border-border bg-background/60 px-1 py-px font-mono text-[10px] text-muted-foreground"
              >
                ⚙ {tool}
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
