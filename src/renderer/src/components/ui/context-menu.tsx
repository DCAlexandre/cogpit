import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { cn } from '@/lib/utils'

export interface MenuItem {
  label?: string
  icon?: ReactNode
  onClick?: () => void
  danger?: boolean
  separator?: boolean
  disabled?: boolean
}

interface Props {
  x: number
  y: number
  items: MenuItem[]
  onClose: () => void
}

const PAD = 8

/**
 * A right-click menu positioned at the cursor and kept fully on-screen (flips/
 * slides off any edge, scrolls if taller than the viewport).
 *
 * Rendered through a portal to <body> ON PURPOSE: the app shell lives inside
 * `#root`, which carries a CSS `zoom` at non-default UI scales. A `position:
 * fixed` menu inside a zoomed ancestor is laid out against the zoomed box, not
 * the real viewport, so `window.innerWidth`-based clamping drifts and the menu
 * runs off the edge. Portaling to <body> escapes the zoom, so cursor coords,
 * `getBoundingClientRect` and the viewport all share one coordinate space again.
 */
export function ContextMenu({ x, y, items, onClose }: Props): JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ x, y })
  const [ready, setReady] = useState(false)

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const r = el.getBoundingClientRect()
    // Slide inward from the right/bottom edge, then guarantee a left/top margin
    // (covers a menu wider/taller than the viewport too).
    setPos({
      x: Math.max(PAD, Math.min(x, window.innerWidth - r.width - PAD)),
      y: Math.max(PAD, Math.min(y, window.innerHeight - r.height - PAD))
    })
    setReady(true)
  }, [x, y])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return createPortal(
    <div
      className="fixed inset-0 z-[90]"
      onClick={onClose}
      onContextMenu={(e) => {
        e.preventDefault()
        onClose()
      }}
    >
      <div
        ref={ref}
        style={{ left: pos.x, top: pos.y, maxHeight: 'calc(100vh - 16px)', visibility: ready ? 'visible' : 'hidden' }}
        onClick={(e) => e.stopPropagation()}
        className="panel absolute min-w-[210px] animate-fade-in overflow-y-auto overflow-x-hidden py-1"
      >
        {items.map((it, i) =>
          it.separator ? (
            <div key={i} className="brass-divider my-1" />
          ) : (
            <button
              key={i}
              disabled={it.disabled}
              onClick={() => {
                it.onClick?.()
                onClose()
              }}
              className={cn(
                'flex w-full items-center gap-2.5 px-3 py-1.5 text-left font-mono text-[13px] transition-colors disabled:pointer-events-none disabled:opacity-40',
                it.danger
                  ? 'text-destructive hover:bg-destructive/10'
                  : 'text-foreground hover:bg-primary/10 hover:text-primary'
              )}
            >
              {it.icon && <span className="shrink-0 opacity-80">{it.icon}</span>}
              {it.label}
            </button>
          )
        )}
      </div>
    </div>,
    document.body
  )
}
