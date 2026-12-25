import { useEffect, useState } from 'react'
import { Loader2, Terminal as TerminalIcon, User, Wrench } from 'lucide-react'
import type { TranscriptMessage } from '@shared/types'
import { Badge } from './ui/badge'
import { Markdown } from './Markdown'
import { cn } from '@/lib/utils'
import { useT } from '@/lib/i18n'

export function TranscriptView({
  filePath,
  assistantLabel
}: {
  filePath: string
  /** Role label for assistant turns — the owning connector's name (default Claude). */
  assistantLabel?: string
}): JSX.Element {
  const t = useT()
  const [messages, setMessages] = useState<TranscriptMessage[] | null>(null)
  const [error, setError] = useState<string | null>(null)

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
      {messages.map((m, i) => (
        <div
          key={i}
          className={cn(
            'rounded-md border p-3 text-sm',
            m.role === 'user' ? 'border-brass/30 bg-brass/5' : 'border-border bg-card'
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
