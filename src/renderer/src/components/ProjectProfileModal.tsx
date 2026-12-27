import { useEffect, useState } from 'react'
import { FilePlus2, X } from 'lucide-react'
import type { ConnectorInfo, ProjectProfile, ProjectSummary } from '@shared/types'
import { Modal } from './ui/modal'
import { Input } from './ui/input'
import { Button } from './ui/button'
import { connectorMeta } from '@/lib/connectors'
import { useT } from '@/lib/i18n'

const EMPTY: ProjectProfile = {
  instructions: '',
  contextFiles: [],
  targets: { agents: true, claude: true, gemini: false },
  defaultConnector: null,
  defaultModel: null,
  updatedAt: ''
}

interface Props {
  project: ProjectSummary | null
  connectors: ConnectorInfo[]
  onClose: () => void
}

/** Universal project AI profile editor: instructions + default context applied
 *  to every engine (AGENTS.md/CLAUDE.md/GEMINI.md managed blocks + Ollama
 *  system-message injection). Opens from the project context menu. */
export function ProjectProfileModal({ project, connectors, onClose }: Props): JSX.Element {
  const t = useT()
  const [profile, setProfile] = useState<ProjectProfile>(EMPTY)
  const [status, setStatus] = useState('')
  const [saving, setSaving] = useState(false)
  const cwd = project?.cwd ?? null

  useEffect(() => {
    setStatus('')
    if (!cwd) return
    void window.api.profile.get(cwd).then((p) => setProfile(p ?? EMPTY))
  }, [cwd])

  const addFiles = async (): Promise<void> => {
    if (!cwd) return
    const picked = await window.api.pickFiles(cwd)
    if (picked.length) {
      setProfile((p) => ({ ...p, contextFiles: [...new Set([...p.contextFiles, ...picked])].slice(0, 20) }))
    }
  }

  const save = async (): Promise<void> => {
    if (!cwd || saving) return
    setSaving(true)
    try {
      const res = await window.api.profile.set(cwd, profile)
      setStatus(
        res.written.length
          ? t('profile.saved', { files: res.written.join(', ') })
          : res.removed.length
            ? t('profile.savedClean', { files: res.removed.join(', ') })
            : t('profile.savedNoop')
      )
    } finally {
      setSaving(false)
    }
  }

  const toggleTarget = (key: keyof ProjectProfile['targets']): void =>
    setProfile((p) => ({ ...p, targets: { ...p.targets, [key]: !p.targets[key] } }))

  const targetChips: { key: keyof ProjectProfile['targets']; label: string }[] = [
    { key: 'agents', label: 'AGENTS.md' },
    { key: 'claude', label: 'CLAUDE.md' },
    { key: 'gemini', label: 'GEMINI.md' }
  ]

  return (
    <Modal
      open={!!project}
      onClose={onClose}
      title={t('profile.title', { name: project?.name ?? '' })}
      className="max-w-2xl"
      footer={
        <div className="flex items-center justify-between gap-2">
          <span className="truncate text-xs text-muted-foreground">{status}</span>
          <div className="flex shrink-0 gap-2">
            <Button variant="ghost" size="sm" onClick={onClose}>
              {t('profile.cancel')}
            </Button>
            <Button size="sm" onClick={() => void save()} disabled={saving || !cwd}>
              {t('profile.save')}
            </Button>
          </div>
        </div>
      }
    >
      <p className="mb-3 text-xs text-muted-foreground">{t('profile.intro')}</p>

      <div className="hud-label mb-1">{t('profile.instructions')}</div>
      <textarea
        value={profile.instructions}
        onChange={(e) => setProfile((p) => ({ ...p, instructions: e.target.value }))}
        placeholder={t('profile.instructionsPh')}
        rows={7}
        className="mb-3 w-full resize-y rounded-md border border-input bg-transparent px-3 py-2 font-mono text-sm shadow-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      />

      <div className="hud-label mb-1">{t('profile.context')}</div>
      <p className="mb-2 text-xs text-muted-foreground">{t('profile.contextHint')}</p>
      {profile.contextFiles.map((f) => (
        <div key={f} className="mb-1 flex items-center gap-2 rounded-md border border-border/60 px-2 py-1 text-xs">
          <span className="min-w-0 flex-1 truncate font-mono">{f}</span>
          <button
            onClick={() => setProfile((p) => ({ ...p, contextFiles: p.contextFiles.filter((x) => x !== f) }))}
            aria-label={t('profile.removeFile')}
            title={t('profile.removeFile')}
            className="shrink-0 text-muted-foreground hover:text-foreground"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ))}
      <Button variant="outline" size="sm" className="mb-3" onClick={() => void addFiles()} disabled={!cwd}>
        <FilePlus2 className="mr-1.5 h-3.5 w-3.5" /> {t('profile.addFile')}
      </Button>

      <div className="hud-label mb-1">{t('profile.targets')}</div>
      <div className="mb-3 flex gap-2">
        {targetChips.map((c) => (
          <button
            key={c.key}
            onClick={() => toggleTarget(c.key)}
            aria-pressed={profile.targets[c.key]}
            className={`rounded-md border px-2.5 py-1.5 font-mono text-xs transition-colors ${
              profile.targets[c.key]
                ? 'border-primary bg-primary/10 text-primary'
                : 'border-border text-muted-foreground'
            }`}
          >
            {c.label}
          </button>
        ))}
      </div>

      <div className="hud-label mb-1">{t('profile.defaults')}</div>
      <div className="flex items-center gap-2">
        <select
          value={profile.defaultConnector ?? ''}
          onChange={(e) => setProfile((p) => ({ ...p, defaultConnector: e.target.value || null }))}
          className="h-8 rounded-md border border-input bg-transparent px-2 text-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          <option value="">{t('profile.defaultNone')}</option>
          {connectors.map((c) => (
            <option key={c.id} value={c.id}>
              {connectorMeta(c.id).label}
            </option>
          ))}
        </select>
        {profile.defaultConnector === 'ollama' && (
          <Input
            value={profile.defaultModel ?? ''}
            onChange={(e) => setProfile((p) => ({ ...p, defaultModel: e.target.value || null }))}
            placeholder={t('profile.model')}
            className="h-8 max-w-[220px]"
          />
        )}
      </div>
    </Modal>
  )
}
