import { useCallback, useEffect, useRef, useState } from 'react'
import { Send, Loader2, ShieldQuestion, Square } from 'lucide-react'
import type { TranscriptMessage, ChatPermissionRequest } from '@shared/types'
import { Button } from './ui/button'
import { cn } from '@/lib/utils'
import { useT } from '@/lib/i18n'

interface Props {
  sessionId?: string
  filePath?: string
  cwd: string | null
}

/**
 * WhatsApp-style view of a running session. The message content is read from the
 * session transcript (re-fetched when the Claude folder changes); sending a message
 * and answering tool-permission prompts go through the Agent SDK driver in the main
 * process. A session shown here has no terminal pty mounted, so there's a single
 * writer and no transcript corruption.
 */
export function ChatView({ sessionId, filePath, cwd }: Props): JSX.Element {
  const t = useT()
  const [messages, setMessages] = useState<TranscriptMessage[]>([])
  const [pending, setPending] = useState<string[]>([]) // optimistic user echoes
  const [busy, setBusy] = useState(false)
  const [perm, setPerm] = useState<ChatPermissionRequest | null>(null)
  const [draft, setDraft] = useState('')
  const scrollRef = useRef<HTMLDivElement>(null)

  const reload = useCallback(() => {
    if (!filePath) return
    void window.api.transcript(filePath).then((m) => {
      setMessages(m)
      setPending([])
    })
  }, [filePath])

  useEffect(() => reload(), [reload])
  useEffect(() => window.api.onSessionsChanged(() => reload()), [reload])

  useEffect(
    () =>
      window.api.onChat?.((e) => {
        if (e.sessionId !== sessionId) return
        if (e.kind === 'busy') setBusy(e.busy)
        else if (e.kind === 'permission') setPerm({ id: e.id, tool: e.tool, input: e.input })
        else if (e.kind === 'error')
          setMessages((m) => [...m, { role: 'system', text: `⚠ ${e.text}`, timestamp: null, tools: [] }])
      }),
    [sessionId]
  )

  useEffect(() => {
    const el = scrollRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [messages, pending, busy, perm])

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
    setPending((p) => [...p, text])
    setDraft('')
    window.api.chat?.send({ sessionId, cwd, text })
  }
  const answer = (allow: boolean): void => {
    if (!perm) return
    window.api.chat?.permission(perm.id, allow)
    setPerm(null)
  }

  return (
    <div className="flex h-full w-full flex-col bg-background/30">
      <div ref={scrollRef} className="min-h-0 flex-1 space-y-2.5 overflow-y-auto px-4 py-3">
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
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> {t('chat.thinking')}
          </div>
        )}
      </div>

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
        <MessageText text={text} />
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

// Minimal, dependency-free, XSS-safe renderer: ``` fenced blocks become monospace
// blocks, everything else is plain text with preserved whitespace. No HTML string
// is ever injected, so no sanitisation is needed.
function MessageText({ text }: { text: string }): JSX.Element {
  const parts = text.split('```')
  return (
    <div className="space-y-1.5 whitespace-pre-wrap break-words font-mono leading-relaxed">
      {parts.map((part, i) =>
        i % 2 === 1 ? (
          <pre key={i} className="overflow-x-auto rounded bg-background/70 p-2 text-[12px] text-primary">
            {stripLang(part)}
          </pre>
        ) : (
          <span key={i}>{part}</span>
        )
      )}
    </div>
  )
}

// Drop an optional leading ```lang line from a fenced block.
function stripLang(block: string): string {
  const nl = block.indexOf('\n')
  if (nl > -1 && block.slice(0, nl).trim().length > 0 && !/\s/.test(block.slice(0, nl).trim())) {
    return block.slice(nl + 1)
  }
  return block
}
