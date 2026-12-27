import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown } from 'lucide-react'
import { cn } from '@/lib/utils'

export interface SelectOption {
  value: string
  label: string
  /** Optional second line (e.g. a model description). */
  hint?: string
}

interface Props {
  value: string
  options: SelectOption[]
  onChange: (value: string) => void
  ariaLabel?: string
  /** Extra classes for the trigger button. */
  className?: string
  disabled?: boolean
}

const PAD = 8

/**
 * Themed replacement for the native <select>: the NATIVE dropdown list is
 * OS-rendered and ignores the app palette entirely (white-on-white on Windows
 * dark themes — see CLAUDE.md "no native form controls"). The trigger matches
 * the old select styling; the list is a portal'd panel like ContextMenu, with
 * full keyboard support (arrows/Home/End/Enter/Escape) and listbox semantics.
 */
export function Select({ value, options, onChange, ariaLabel, className, disabled }: Props): JSX.Element {
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const [pos, setPos] = useState({ x: 0, y: 0, w: 0 })
  const [ready, setReady] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const current = options.find((o) => o.value === value)

  const show = (): void => {
    if (disabled) return
    const r = triggerRef.current?.getBoundingClientRect()
    if (!r) return
    setPos({ x: r.left, y: r.bottom + 4, w: r.width })
    setActive(Math.max(0, options.findIndex((o) => o.value === value)))
    setReady(false)
    setOpen(true)
  }
  const close = (): void => {
    setOpen(false)
    triggerRef.current?.focus()
  }
  const pick = (v: string): void => {
    onChange(v)
    close()
  }

  // Clamp the open list to the viewport (flip above the trigger if needed).
  useLayoutEffect(() => {
    if (!open) return
    const el = listRef.current
    const r = triggerRef.current?.getBoundingClientRect()
    if (!el || !r) return
    const lr = el.getBoundingClientRect()
    let y = r.bottom + 4
    if (y + lr.height > window.innerHeight - PAD) y = Math.max(PAD, r.top - lr.height - 4)
    setPos({ x: Math.max(PAD, Math.min(r.left, window.innerWidth - lr.width - PAD)), y, w: r.width })
    setReady(true)
    el.querySelector<HTMLElement>('[data-active="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [open, active])

  // The list is anchored to a fixed point: any scroll/resize invalidates it.
  useEffect(() => {
    if (!open) return
    const dismiss = (): void => setOpen(false)
    window.addEventListener('resize', dismiss)
    window.addEventListener('scroll', dismiss, true)
    return () => {
      window.removeEventListener('resize', dismiss)
      window.removeEventListener('scroll', dismiss, true)
    }
  }, [open])

  const onKey = (e: React.KeyboardEvent): void => {
    if (!open) {
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        show()
      }
      return
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      // Closing the LIST must not bubble into a parent modal's Escape handler.
      e.stopPropagation()
      close()
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      setActive((i) => Math.min(options.length - 1, i + 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActive((i) => Math.max(0, i - 1))
    } else if (e.key === 'Home') {
      e.preventDefault()
      setActive(0)
    } else if (e.key === 'End') {
      e.preventDefault()
      setActive(options.length - 1)
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      const o = options[active]
      if (o) pick(o.value)
    } else if (e.key === 'Tab') {
      setOpen(false)
    }
  }

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => (open ? setOpen(false) : show())}
        onKeyDown={onKey}
        className={cn(
          'relative h-9 appearance-none rounded-md border border-input bg-input/60 pl-3 pr-8 text-left text-sm text-foreground transition-colors hover:border-primary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50',
          className
        )}
      >
        <span className="block truncate">{current?.label ?? ''}</span>
        <ChevronDown className="pointer-events-none absolute right-2 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
      </button>
      {open &&
        createPortal(
          <div className="fixed inset-0 z-[95]" onMouseDown={() => setOpen(false)}>
            <div
              ref={listRef}
              role="listbox"
              aria-label={ariaLabel}
              onMouseDown={(e) => e.stopPropagation()}
              style={{
                left: pos.x,
                top: pos.y,
                minWidth: pos.w,
                maxHeight: 'min(320px, calc(100vh - 16px))',
                visibility: ready ? 'visible' : 'hidden'
              }}
              className="panel absolute max-w-[min(420px,90vw)] animate-fade-in overflow-y-auto overflow-x-hidden py-1"
            >
              {options.map((o, i) => {
                const selected = o.value === value
                return (
                  <button
                    key={o.value || `__${i}`}
                    role="option"
                    aria-selected={selected}
                    data-active={i === active}
                    onMouseEnter={() => setActive(i)}
                    onClick={() => pick(o.value)}
                    className={cn(
                      'flex w-full items-start gap-2 px-3 py-1.5 text-left font-mono text-[13px] transition-colors',
                      i === active ? 'bg-primary/10 text-primary' : 'text-foreground'
                    )}
                  >
                    <Check className={cn('mt-0.5 h-3.5 w-3.5 shrink-0', selected ? 'opacity-90' : 'opacity-0')} />
                    <span className="min-w-0">
                      <span className="block truncate">{o.label}</span>
                      {o.hint && <span className="block truncate text-[11px] text-muted-foreground">{o.hint}</span>}
                    </span>
                  </button>
                )
              })}
            </div>
          </div>,
          document.body
        )}
    </>
  )
}
