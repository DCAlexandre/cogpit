import { useEffect, useRef, useState } from 'react'
import { X, ChevronDown, ChevronUp, TerminalSquare, Pause, Smartphone, Loader2 } from 'lucide-react'
import type { TerminalTarget, SessionState } from '@shared/types'
import { TerminalView } from './TerminalView'
import { ChatView } from './ChatView'
import { connectorMeta } from '@/lib/connectors'
import { Button } from './ui/button'
import { cn } from '@/lib/utils'
import { useT } from '@/lib/i18n'

export interface OpenTerminal {
  key: string
  target: TerminalTarget
  title: string
  sessionId?: string
  /** Epoch ms when this tab was opened/restored. A "new" tab uses it to only
   *  adopt a conversation Claude created AFTER it started (promotion, see App). */
  openedAt?: number
}

interface Props {
  terminals: OpenTerminal[]
  activeKey: string | null
  collapsed: boolean
  onActivate: (key: string) => void
  onClose: (key: string) => void
  onReorder: (fromKey: string, toKey: string) => void
  onToggleCollapse: () => void
  /** sessionId -> phone label for sessions a phone has taken over (tab paused). */
  mobileControlled: Map<string, string>
  /** "Reprendre": reclaim a phone-controlled session (reloads its tab). */
  onReclaim: (sessionId: string) => void
  /** Keys whose TerminalView may mount now. A restored tab outside this set is
   *  queued (no pty yet) so we don't spawn every session's pty at once. */
  warmKeys: Set<string>
  /** A warmed tab finished spawning its pty → the dock can warm the next queued one. */
  onReady: (key: string) => void
  /** Right-click on a session in the list → the same menu as a history row. */
  onContextMenu?: (term: OpenTerminal, x: number, y: number) => void
  /** Project/folder label shown under each session title. */
  projectFor?: (term: OpenTerminal) => string | null
  /** Live state of a session (drives its status LED colour). */
  stateFor?: (term: OpenTerminal) => SessionState | undefined
  /** Render running sessions as an interactive chat instead of the terminal. */
  chatMode?: boolean
  /** Resolve a term to its chat context (session id + transcript path + cwd). */
  chatInfoFor?: (term: OpenTerminal) => { sessionId?: string; filePath?: string; cwd: string | null } | null
}

const STRIP_H = 34
// Room the rest of the window needs: top bar + stats bar + this strip + a little
// content. The dock pane is capped to the window minus this, so it can never push
// its own bottom (and the prompt) or the stats bar off-screen.
const CHROME = 170
// Width of the right-hand session list (VS Code-style: terminal left, list right).
const LIST_W = 232

export function TerminalDock({
  terminals,
  activeKey,
  collapsed,
  onActivate,
  onClose,
  onReorder,
  onToggleCollapse,
  mobileControlled,
  onReclaim,
  warmKeys,
  onReady,
  onContextMenu,
  projectFor,
  stateFor,
  chatMode,
  chatInfoFor
}: Props): JSX.Element {
  const t = useT()
  const [height, setHeight] = useState(340)
  const [maxPane, setMaxPane] = useState(() => Math.max(160, window.innerHeight - CHROME))
  const [resizing, setResizing] = useState(false)
  const dragKey = useRef<string | null>(null)
  const [dragOverKey, setDragOverKey] = useState<string | null>(null)

  useEffect(() => {
    const onResize = (): void => setMaxPane(Math.max(160, window.innerHeight - CHROME))
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  const paneH = Math.min(height, maxPane)

  const startResize = (e: React.MouseEvent): void => {
    e.preventDefault()
    setResizing(true)
    const startY = e.clientY
    const startH = paneH
    const onMove = (ev: MouseEvent): void => {
      setHeight(Math.min(maxPane, Math.max(160, startH + (startY - ev.clientY))))
    }
    const onUp = (): void => {
      setResizing(false)
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  return (
    <section
      className="relative flex shrink-0 flex-col border-t border-primary/25 bg-card"
      style={{ height: collapsed ? STRIP_H : paneH + STRIP_H }}
    >
      {!collapsed && (
        <div
          onMouseDown={startResize}
          className="absolute inset-x-0 -top-1 z-10 h-2 cursor-row-resize"
          title={t('dock.resize')}
          aria-hidden
        />
      )}

      {/* Header: label + count + collapse. The running sessions themselves live
          in the right-hand list below, VS Code-style. */}
      <div className="flex h-[34px] shrink-0 items-center gap-1.5 border-b border-border bg-background/60 px-2">
        <TerminalSquare className="h-3.5 w-3.5 shrink-0 text-primary" />
        <span className="hud-label shrink-0">{t('dock.label')}</span>
        <span className="font-mono text-[10px] text-muted-foreground/70">[{terminals.length}]</span>
        <div className="flex-1" />
        <Button
          size="icon"
          variant="ghost"
          data-testid="dock-collapse"
          className="h-7 w-7 shrink-0 text-muted-foreground hover:text-primary"
          onClick={onToggleCollapse}
          title={collapsed ? t('dock.show') : t('dock.collapse')}
          aria-label={collapsed ? t('dock.showAria') : t('dock.collapseAria')}
        >
          {collapsed ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
        </Button>
      </div>

      {/* Body: active terminal on the left, the stacked session list on the right.
          Collapsing just hides the body; it must never unmount a TerminalView or
          its pty would be killed. */}
      <div className={cn('flex min-h-0 flex-1', collapsed && 'hidden')}>
        {/* Stacked terminals — ALWAYS mounted (so ptys keep running), only the
            active one shown. */}
        <div className="relative min-h-0 flex-1">
          {terminals.map((term) => {
            const device = term.sessionId ? mobileControlled.get(term.sessionId) : undefined
            const warm = warmKeys.has(term.key)
            // Managed sessions (Ollama, universal) have no CLI to pty — they are
            // ALWAYS a chat view, whatever the global chat-mode setting says.
            const connectorId = term.target.kind === 'resume' ? term.target.session?.connectorId : undefined
            const managed = connectorId === 'ollama' || connectorId === 'cogpit-chat'
            const asChat = chatMode || managed
            const chatInfo = asChat ? chatInfoFor?.(term) ?? null : null
            return (
              <div key={term.key} className={cn('absolute inset-0', term.key !== activeKey && 'hidden')}>
                {device ? (
                  // Paused: the TerminalView is unmounted (its pty killed) while a
                  // phone drives. Clearing control remounts it → `claude --resume`.
                  <PausedTab device={device} onReclaim={() => onReclaim(term.sessionId as string)} />
                ) : asChat ? (
                  // Chat mode: drive the session via its chat engine (Agent SDK for
                  // Claude, the managed drivers otherwise). No TerminalView is
                  // mounted, so no pty runs → a single writer, no transcript clash.
                  <ChatView
                    sessionId={chatInfo?.sessionId}
                    filePath={chatInfo?.filePath}
                    cwd={chatInfo?.cwd ?? null}
                    active={!collapsed && term.key === activeKey}
                    connectorId={connectorId}
                    engineLabel={connectorId ? connectorMeta(connectorId).label : undefined}
                  />
                ) : warm ? (
                  <TerminalView
                    target={term.target}
                    integrated
                    active={!collapsed && term.key === activeKey}
                    resizing={resizing}
                    onReady={() => onReady(term.key)}
                  />
                ) : (
                  // Restored but still queued: no TerminalView yet (so no pty spawns).
                  <QueuedTab />
                )}
              </div>
            )
          })}
        </div>

        {/* Right-hand session list (replaces the old horizontal tab strip). */}
        <aside
          className="flex shrink-0 flex-col overflow-y-auto border-l border-border bg-background/40"
          style={{ width: LIST_W }}
        >
          {terminals.map((term) => {
            const on = term.key === activeKey
            const paused = !!term.sessionId && mobileControlled.has(term.sessionId)
            const queued = !paused && !warmKeys.has(term.key)
            const project = projectFor?.(term) ?? null
            const state = paused || queued ? undefined : stateFor?.(term)
            return (
              <div
                key={term.key}
                draggable
                onClick={() => onActivate(term.key)}
                onContextMenu={(e) => {
                  if (!onContextMenu) return
                  e.preventDefault()
                  onContextMenu(term, e.clientX, e.clientY)
                }}
                onDragStart={(e) => {
                  dragKey.current = term.key
                  e.dataTransfer.effectAllowed = 'move'
                  e.dataTransfer.setData('text/plain', term.key)
                }}
                onDragOver={(e) => {
                  if (!dragKey.current || dragKey.current === term.key) return
                  e.preventDefault()
                  e.dataTransfer.dropEffect = 'move'
                  if (dragOverKey !== term.key) setDragOverKey(term.key)
                }}
                onDragLeave={() => setDragOverKey((k) => (k === term.key ? null : k))}
                onDrop={(e) => {
                  e.preventDefault()
                  const from = dragKey.current
                  dragKey.current = null
                  setDragOverKey(null)
                  if (from && from !== term.key) onReorder(from, term.key)
                }}
                onDragEnd={() => {
                  dragKey.current = null
                  setDragOverKey(null)
                }}
                className={cn(
                  'group flex shrink-0 cursor-pointer items-center gap-2 border-l-2 px-2.5 py-2 font-mono text-[11px] transition-colors',
                  on
                    ? 'border-l-live bg-live/10 text-live'
                    : 'border-l-transparent text-muted-foreground hover:bg-muted hover:text-foreground',
                  dragOverKey === term.key && 'ring-1 ring-inset ring-primary/70'
                )}
                title={project ? `${term.title} — ${project}` : term.title}
              >
                {paused ? (
                  <span className="flex shrink-0" title={t('dock.pausedShort')}>
                    <Pause className="h-3 w-3 text-primary" />
                  </span>
                ) : queued ? (
                  <span className="led led-active animate-led-pulse" title={t('dock.queued')} />
                ) : (
                  <StateLed state={state} on={on} t={t} />
                )}
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate leading-tight">{term.title}</span>
                  {project && (
                    <span className="truncate text-[10px] leading-tight text-muted-foreground/60">
                      {project}
                    </span>
                  )}
                </div>
                <button
                  onClick={(e) => {
                    e.stopPropagation()
                    onClose(term.key)
                  }}
                  className="shrink-0 rounded-sm p-0.5 opacity-0 transition-opacity hover:bg-destructive/20 hover:text-destructive group-hover:opacity-100"
                  title={t('dock.closeSession')}
                  aria-label={t('dock.closeSession')}
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            )
          })}
        </aside>
      </div>
    </section>
  )
}

/** Status LED coloured by the session's live state:
 *  working = theme-colour pulse, waiting (needs you) = red pulse, idle = steady grey.
 *  Idle is grey (not a theme colour) so it never clashes with "working" on the green
 *  palette, where the theme colour and the old "live" green looked alike. Unknown
 *  state (hooks not wired / not yet reported) falls back to idle grey. */
function StateLed({
  state,
  on,
  t
}: {
  state: SessionState | undefined
  on: boolean
  t: ReturnType<typeof useT>
}): JSX.Element {
  if (state === 'working')
    return <span className="led led-active animate-led-pulse" title={t('dock.stateWorking')} />
  if (state === 'waiting')
    return <span className="led led-danger animate-led-pulse" title={t('dock.stateWaiting')} />
  return <span className={cn('led led-idle', on && 'animate-led-pulse')} title={t('dock.stateIdle')} />
}

/** Placeholder for a restored tab waiting its turn to load. No TerminalView is
 *  mounted yet, so no pty spawns — the point of the staggered restore. Rarely
 *  seen (the selected tab warms first), it's the fallback if the user opens a
 *  still-queued tab before its turn (selecting it warms it right away). */
function QueuedTab(): JSX.Element {
  const t = useT()
  return (
    <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-background/40 text-center">
      <Loader2 className="h-5 w-5 animate-spin text-primary/70" />
      <div className="text-xs text-muted-foreground">{t('dock.queuedHint')}</div>
    </div>
  )
}

/** Overlay shown in a dock tab while a phone drives that session. The pty is
 *  gone; "Reprendre" reclaims control and reloads the conversation on the PC. */
function PausedTab({ device, onReclaim }: { device: string; onReclaim: () => void }): JSX.Element {
  const t = useT()
  return (
    <div className="flex h-full w-full flex-col items-center justify-center gap-4 bg-background/70 p-6 text-center">
      <div className="flex items-center gap-2 text-primary">
        <Pause className="h-5 w-5" />
        <Smartphone className="h-5 w-5" />
      </div>
      <div className="max-w-sm text-sm font-medium text-foreground">{t('dock.controlledBy', { device })}</div>
      <div className="max-w-sm text-xs text-muted-foreground">{t('dock.controlledHint')}</div>
      <Button
        onClick={onReclaim}
        variant="outline"
        className="border-primary/50 text-primary hover:bg-primary/10"
      >
        {t('dock.reclaim')}
      </Button>
    </div>
  )
}
