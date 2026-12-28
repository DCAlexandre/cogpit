import { useCallback, useEffect, useState } from 'react'
import { FolderOpen, Pencil, Play, Plus, Trash2 } from 'lucide-react'
import type { Routine } from '@shared/types'
import { Modal } from './ui/modal'
import { Input } from './ui/input'
import { Button } from './ui/button'
import { Select } from './ui/select'
import { cn } from '@/lib/utils'
import { useT } from '@/lib/i18n'
import { formatRelative } from '@/lib/format'

interface Props {
  open: boolean
  onClose: () => void
}

type Draft = Partial<Routine> & { name: string; cwd: string; prompt: string }

const EMPTY_DRAFT: Draft = {
  name: '',
  cwd: '',
  prompt: '',
  engine: 'ollama',
  model: null,
  schedule: { kind: 'daily', time: '09:00' },
  enabled: true
}

/** Scheduled routines manager (phase 3): list + editor. Each run creates a
 *  universal conversation tagged "⏱ <name>" in the library. */
export function RoutinesModal({ open, onClose }: Props): JSX.Element {
  const t = useT()
  const [routines, setRoutines] = useState<Routine[]>([])
  const [draft, setDraft] = useState<Draft | null>(null)

  const refresh = useCallback(() => {
    void window.api.routines?.list().then(setRoutines)
  }, [])
  useEffect(() => {
    if (open) {
      setDraft(null)
      refresh()
    }
  }, [open, refresh])

  const save = async (): Promise<void> => {
    if (!draft || !draft.name.trim() || !draft.cwd.trim() || !draft.prompt.trim()) return
    await window.api.routines?.save(draft)
    setDraft(null)
    refresh()
  }

  const scheduleLabel = (r: Routine): string =>
    r.schedule.kind === 'daily'
      ? t('routines.dailyAt', { time: r.schedule.time ?? '09:00' })
      : t('routines.everyHours', { hours: String(r.schedule.hours ?? 24) })

  return (
    <Modal open={open} onClose={onClose} title={t('routines.title')} className="max-w-2xl">
      <p className="mb-3 text-xs text-muted-foreground">{t('routines.intro')}</p>

      {!draft && (
        <>
          {routines.length === 0 && <p className="py-6 text-center text-sm text-muted-foreground">{t('routines.empty')}</p>}
          {routines.map((r) => (
            <div key={r.id} className="mb-1.5 flex items-center gap-2 rounded-md border border-border/60 px-3 py-2">
              <span
                className={cn('led shrink-0', r.lastStatus === 'ok' && 'led-active')}
                title={r.lastStatus === 'error' ? (r.lastError ?? 'error') : (r.lastStatus ?? '—')}
                style={r.lastStatus === 'error' ? { background: 'hsl(var(--destructive))' } : undefined}
              />
              <span className="min-w-0 flex-1">
                <span className={cn('block truncate text-sm', !r.enabled && 'opacity-50')}>{r.name}</span>
                <span className="block truncate text-[11px] text-muted-foreground">
                  {scheduleLabel(r)} · {r.engine === 'ollama' ? (r.model ?? 'ollama') : 'claude'} ·{' '}
                  {r.lastRunAt ? t('routines.lastRun', { when: formatRelative(r.lastRunAt) }) : t('routines.neverRan')}
                </span>
              </span>
              <Button
                size="icon"
                variant="ghost"
                className="h-8 w-8"
                title={t('routines.runNow')}
                aria-label={t('routines.runNow')}
                onClick={() => {
                  void window.api.routines?.run(r.id)
                  window.setTimeout(refresh, 500)
                }}
              >
                <Play className="h-3.5 w-3.5" />
              </Button>
              <Button
                size="icon"
                variant="ghost"
                className="h-8 w-8"
                title={t('routines.edit')}
                aria-label={t('routines.edit')}
                onClick={() => setDraft({ ...r })}
              >
                <Pencil className="h-3.5 w-3.5" />
              </Button>
              <Button
                size="icon"
                variant="ghost"
                className="h-8 w-8 text-destructive"
                title={t('routines.delete')}
                aria-label={t('routines.delete')}
                onClick={() => {
                  if (window.confirm(t('routines.deleteConfirm', { name: r.name }))) {
                    void window.api.routines?.delete(r.id).then(refresh)
                  }
                }}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            </div>
          ))}
          <Button variant="outline" size="sm" className="mt-2 gap-1.5" onClick={() => setDraft({ ...EMPTY_DRAFT })}>
            <Plus className="h-3.5 w-3.5" /> {t('routines.add')}
          </Button>
        </>
      )}

      {draft && (
        <div className="space-y-3">
          <div>
            <div className="hud-label mb-1">{t('routines.name')}</div>
            <Input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder={t('routines.namePh')} />
          </div>
          <div>
            <div className="hud-label mb-1">{t('routines.folder')}</div>
            <div className="flex gap-2">
              <Input
                value={draft.cwd}
                onChange={(e) => setDraft({ ...draft, cwd: e.target.value })}
                placeholder={'C:\\projects\\my-app'}
                className="flex-1 font-mono text-xs"
              />
              <Button
                variant="outline"
                size="icon"
                title={t('routines.browse')}
                aria-label={t('routines.browse')}
                onClick={() => void window.api.pickFolder().then((d) => d && setDraft({ ...draft, cwd: d }))}
              >
                <FolderOpen className="h-4 w-4" />
              </Button>
            </div>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <div>
              <div className="hud-label mb-1">{t('routines.engine')}</div>
              <Select
                value={draft.engine ?? 'ollama'}
                onChange={(v) => setDraft({ ...draft, engine: v as Routine['engine'] })}
                ariaLabel={t('routines.engine')}
                options={[
                  { value: 'ollama', label: 'Ollama' },
                  { value: 'claude-code', label: 'Claude' }
                ]}
              />
            </div>
            {draft.engine === 'ollama' && (
              <div className="min-w-0 flex-1">
                <div className="hud-label mb-1">{t('routines.model')}</div>
                <Input
                  value={draft.model ?? ''}
                  onChange={(e) => setDraft({ ...draft, model: e.target.value || null })}
                  placeholder={t('routines.modelPh')}
                  className="font-mono text-xs"
                />
              </div>
            )}
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <div>
              <div className="hud-label mb-1">{t('routines.schedule')}</div>
              <Select
                value={draft.schedule?.kind ?? 'daily'}
                onChange={(v) =>
                  setDraft({
                    ...draft,
                    schedule: v === 'daily' ? { kind: 'daily', time: '09:00' } : { kind: 'interval', hours: 24 }
                  })
                }
                ariaLabel={t('routines.schedule')}
                options={[
                  { value: 'daily', label: t('routines.kindDaily') },
                  { value: 'interval', label: t('routines.kindInterval') }
                ]}
              />
            </div>
            {draft.schedule?.kind === 'daily' ? (
              <Input
                value={draft.schedule.time ?? '09:00'}
                onChange={(e) => setDraft({ ...draft, schedule: { kind: 'daily', time: e.target.value } })}
                placeholder="09:00"
                className="w-24 font-mono"
                aria-label={t('routines.time')}
              />
            ) : (
              <Input
                value={String(draft.schedule?.hours ?? 24)}
                onChange={(e) => setDraft({ ...draft, schedule: { kind: 'interval', hours: Number(e.target.value) || 24 } })}
                className="w-20 font-mono"
                aria-label={t('routines.hours')}
              />
            )}
          </div>
          <div>
            <div className="hud-label mb-1">{t('routines.prompt')}</div>
            <textarea
              value={draft.prompt}
              onChange={(e) => setDraft({ ...draft, prompt: e.target.value })}
              placeholder={t('routines.promptPh')}
              rows={4}
              className="w-full resize-y rounded-md border border-input bg-transparent px-3 py-2 font-mono text-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setDraft(null)}>
              {t('routines.cancel')}
            </Button>
            <Button size="sm" onClick={() => void save()} disabled={!draft.name.trim() || !draft.cwd.trim() || !draft.prompt.trim()}>
              {t('routines.save')}
            </Button>
          </div>
        </div>
      )}
    </Modal>
  )
}
