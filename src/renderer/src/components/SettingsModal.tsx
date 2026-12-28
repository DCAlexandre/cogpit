import { useEffect, useState } from 'react'
import { RefreshCw, Trash2, ChevronDown, Smartphone, RotateCcw, Globe, Copy, Check, FolderDown, Timer } from 'lucide-react'
import type { AppInfo, ClaudeInfo, DisplayFont, FontScale, LanguageSetting, MobileStatus, OllamaModelInfo, Palette, Settings, WireguardResult } from '@shared/types'
import { Modal } from './ui/modal'
import { Button } from './ui/button'
import { Select } from './ui/select'
import { ollamaHint } from '@/lib/ollamaHint'
import { cn } from '@/lib/utils'
import { useT } from '@/lib/i18n'

const PALETTES: { id: Palette; label: string; from: string; to: string }[] = [
  { id: 'amber', label: 'Steampunk', from: '#ffcf4d', to: '#ff9d00' },
  { id: 'pipboy', label: 'Pip-Boy', from: '#5cff9d', to: '#13c957' },
  { id: 'rose', label: 'Synthwave', from: '#f58ac0', to: '#c05cff' }
]

const FONTS: { id: DisplayFont; key: string; sample: string }[] = [
  { id: 'oxanium', key: 'settings.font.oxanium', sample: 'Oxanium' },
  { id: 'orbitron', key: 'settings.font.orbitron', sample: 'Orbitron' },
  { id: 'chakra', key: 'settings.font.chakra', sample: '"Chakra Petch"' },
  { id: 'pressstart', key: 'settings.font.pressstart', sample: '"Press Start 2P"' },
  { id: 'vt323', key: 'settings.font.vt323', sample: 'VT323' }
]

const SCALES: { id: FontScale; key: string }[] = [
  { id: 'sm', key: 'settings.scale.sm' },
  { id: 'md', key: 'settings.scale.md' },
  { id: 'lg', key: 'settings.scale.lg' }
]

// Language option labels are shown in their own language (plus a translated "auto").
const LANGUAGES: { id: LanguageSetting; key?: string; label?: string }[] = [
  { id: 'auto', key: 'settings.language.auto' },
  { id: 'fr', label: 'Français' },
  { id: 'en', label: 'English' }
]

interface Props {
  open: boolean
  onClose: () => void
  settings: Settings
  appInfo: AppInfo | null
  scanning: boolean
  onChange: (patch: Partial<Settings>) => void
  onRescan: () => void
  onOpenTrash: () => void
  onOpenRoutines: () => void
}

export function SettingsModal({
  open,
  onClose,
  settings,
  appInfo,
  scanning,
  onChange,
  onRescan,
  onOpenTrash,
  onOpenRoutines
}: Props): JSX.Element {
  const t = useT()
  const ptyOk = appInfo?.pty.available ?? false
  return (
    <Modal open={open} onClose={onClose} title={t('settings.title')} className="max-w-xl">
      <div className="space-y-5 text-sm">
        <section className="space-y-3">
          <h3 className="font-display text-brass">{t('settings.appearance')}</h3>

          <div>
            <div className="hud-label mb-1.5">{t('settings.mode')}</div>
            <div className="flex gap-2">
              {(['system', 'dark', 'light'] as const).map((m) => (
                <button
                  key={m}
                  onClick={() => onChange({ theme: m })}
                  className={cn(
                    'flex-1 rounded-md border px-3 py-2 transition-colors',
                    settings.theme === m ? 'border-primary bg-primary/15 text-foreground' : 'border-border hover:bg-muted'
                  )}
                >
                  {t(`settings.mode.${m}`)}
                </button>
              ))}
            </div>
          </div>

          <div>
            <div className="hud-label mb-1.5">{t('settings.palette')}</div>
            <div className="flex gap-2">
              {PALETTES.map((p) => (
                <button
                  key={p.id}
                  onClick={() => onChange({ palette: p.id })}
                  className={cn(
                    'flex flex-1 items-center gap-2 rounded-md border px-3 py-2 transition-colors',
                    settings.palette === p.id ? 'border-primary bg-primary/15 text-foreground' : 'border-border hover:bg-muted'
                  )}
                >
                  <span
                    className="h-4 w-4 shrink-0 rounded-full border border-black/30"
                    style={{ backgroundImage: `linear-gradient(135deg, ${p.from}, ${p.to})` }}
                  />
                  <span className="truncate">{p.label}</span>
                </button>
              ))}
            </div>
          </div>

          <div>
            <div className="hud-label mb-1.5">{t('settings.font')}</div>
            <Select
              value={settings.displayFont}
              onChange={(v) => onChange({ displayFont: v as DisplayFont })}
              options={FONTS.map((f) => ({ value: f.id, label: t(f.key) }))}
              ariaLabel={t('settings.font')}
              className="w-full"
            />
            <div
              className="mt-2 rounded-md border border-border bg-background/40 px-3 py-2 text-lg text-primary"
              style={{ fontFamily: `${FONTS.find((f) => f.id === settings.displayFont)?.sample}, monospace` }}
            >
              COGPIT — Session Deck 0123
            </div>
          </div>

          <div>
            <div className="hud-label mb-1.5">{t('settings.scale')}</div>
            <div className="flex gap-2">
              {SCALES.map((s) => (
                <button
                  key={s.id}
                  onClick={() => onChange({ fontScale: s.id })}
                  className={cn(
                    'flex-1 rounded-md border px-3 py-2 transition-colors',
                    settings.fontScale === s.id ? 'border-primary bg-primary/15 text-foreground' : 'border-border hover:bg-muted'
                  )}
                >
                  {t(s.key)}
                </button>
              ))}
            </div>
          </div>

          <div>
            <div className="hud-label mb-1.5">{t('settings.language')}</div>
            <Select
              value={settings.language}
              onChange={(v) => onChange({ language: v as LanguageSetting })}
              options={LANGUAGES.map((l) => ({ value: l.id, label: l.key ? t(l.key) : (l.label ?? l.id) }))}
              ariaLabel={t('settings.language')}
              className="w-full"
            />
          </div>
        </section>

        <section className="space-y-1">
          <h3 className="mb-2 font-display text-brass">{t('settings.display')}</h3>
          <Toggle label={t('settings.groupByProject')} value={settings.groupByProject} onChange={(v) => onChange({ groupByProject: v })} />
          <Toggle label={t('settings.showAgents')} value={settings.showAgents} onChange={(v) => onChange({ showAgents: v })} />
          <Toggle label={t('settings.showHidden')} value={settings.showHidden} onChange={(v) => onChange({ showHidden: v })} />
          <Toggle
            label={t('settings.confirmDelete')}
            value={settings.confirmPermanentDelete}
            onChange={(v) => onChange({ confirmPermanentDelete: v })}
          />
        </section>

        <section>
          <h3 className="mb-2 font-display text-brass">{t('settings.terminal')}</h3>
          <div className="flex gap-2">
            <button
              onClick={() => ptyOk && onChange({ terminalMode: 'integrated' })}
              disabled={!ptyOk}
              className={cn(
                'flex-1 rounded-md border px-3 py-2 transition-colors',
                settings.terminalMode === 'integrated' && ptyOk
                  ? 'border-brass bg-brass/15 text-foreground'
                  : 'border-border hover:bg-muted',
                !ptyOk && 'cursor-not-allowed opacity-50'
              )}
            >
              {t('settings.integrated')}
            </button>
            <button
              onClick={() => onChange({ terminalMode: 'external' })}
              className={cn(
                'flex-1 rounded-md border px-3 py-2 transition-colors',
                settings.terminalMode === 'external'
                  ? 'border-brass bg-brass/15 text-foreground'
                  : 'border-border hover:bg-muted'
              )}
            >
              {t('settings.external')}
            </button>
          </div>
          {!ptyOk && <p className="mt-2 text-xs text-muted-foreground">{t('settings.ptyUnavailable')}</p>}
          <div className="mt-3">
            <Toggle label={t('settings.chatMode')} value={settings.chatMode} onChange={(v) => onChange({ chatMode: v })} />
            <p className="px-1 text-xs text-muted-foreground">{t('settings.chatModeHint')}</p>
          </div>
          <div className="mt-3">
            <Toggle label={t('settings.notifyOnIdle')} value={settings.notifyOnIdle} onChange={(v) => onChange({ notifyOnIdle: v })} />
            <p className="px-1 text-xs text-muted-foreground">{t('settings.notifyOnIdleHint')}</p>
          </div>
        </section>

        <OllamaSection settings={settings} onChange={onChange} />

        <MobileAccessSection />

        <WireguardSection />

        <section>
          <h3 className="mb-2 font-display text-brass">{t('settings.actions')}</h3>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" className="flex-1 gap-1.5" onClick={onRescan}>
              <RefreshCw className={cn('h-3.5 w-3.5', scanning && 'animate-spin text-primary')} />
              {t('settings.refresh')}
            </Button>
            <Button variant="outline" size="sm" className="flex-1 gap-1.5" onClick={onOpenTrash}>
              <Trash2 className="h-3.5 w-3.5" /> {t('settings.trashBtn')}
            </Button>
            <Button variant="outline" size="sm" className="flex-1 gap-1.5" data-testid="open-routines" onClick={onOpenRoutines}>
              <Timer className="h-3.5 w-3.5" /> {t('settings.routines')}
            </Button>
          </div>
          <label className="mt-3 block">
            <span className="hud-label">{t('settings.budget')}</span>
            <input
              type="number"
              min={0}
              step={0.5}
              value={settings.dailyBudgetUsd}
              onChange={(e) => onChange({ dailyBudgetUsd: Math.max(0, Number(e.target.value) || 0) })}
              className="mt-1 block w-32 rounded-md border border-input bg-input/60 px-2.5 py-1.5 font-mono text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
            <p className="mt-1 text-xs text-muted-foreground">{t('settings.budgetHint')}</p>
          </label>
        </section>

        {appInfo && (
          <section className="space-y-1.5 rounded-md border bg-background/40 p-3 text-xs text-muted-foreground">
            <span className="hud-label">{t('settings.connectors')}</span>
            <div className="space-y-1">
              {appInfo.connectors.map((c) => {
                const off = settings.disabledConnectors.includes(c.id)
                const enabledCount = appInfo.connectors.filter(
                  (x) => !settings.disabledConnectors.includes(x.id)
                ).length
                // The last enabled connector can't be switched off (nothing left
                // to scan or launch) — the main process clamps this too.
                const lastOne = !off && enabledCount <= 1
                const toggle = (): void =>
                  onChange({
                    disabledConnectors: off
                      ? settings.disabledConnectors.filter((id) => id !== c.id)
                      : [...settings.disabledConnectors, c.id]
                  })
                return (
                  <div key={c.id} data-testid={`connector-${c.id}`} className="flex items-center justify-between gap-2">
                    <span className={cn('flex min-w-0 items-center gap-1.5', off ? 'text-muted-foreground/50' : 'text-foreground')}>
                      <span className={cn('led shrink-0', c.available && !off ? 'led-active' : 'led-idle')} />
                      <span className="truncate font-mono">{c.label}</span>
                      <span className="shrink-0 text-[10px] uppercase tracking-wider text-muted-foreground/60">
                        {t(c.kind === 'managed' ? 'settings.connectorManaged' : 'settings.connectorScanner')}
                      </span>
                    </span>
                    <span className="flex shrink-0 items-center gap-2">
                      <span className="font-mono text-[10px]">
                        {off
                          ? t('settings.connectorOff')
                          : c.available
                            ? t('settings.connectorReady')
                            : t('settings.connectorUnavailable')}
                      </span>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={!off}
                        aria-label={c.label}
                        data-testid={`connector-toggle-${c.id}`}
                        disabled={lastOne}
                        title={lastOne ? t('settings.connectorLastHint') : undefined}
                        onClick={toggle}
                        className={cn(
                          'relative inline-flex h-4 w-7 shrink-0 items-center rounded-full border transition-colors',
                          !off ? 'border-primary/60 bg-primary' : 'border-border bg-muted',
                          lastOne && 'cursor-not-allowed opacity-50'
                        )}
                      >
                        <span
                          className={cn(
                            'inline-block h-2.5 w-2.5 rounded-full bg-white shadow-[0_1px_2px_rgb(0_0_0/0.55)] transition-transform',
                            !off ? 'translate-x-3.5' : 'translate-x-0.5'
                          )}
                        />
                      </button>
                    </span>
                  </div>
                )
              })}
            </div>
            <div className="brass-divider my-1" />
            <div className="flex justify-between gap-2">
              <span>{t('settings.sessionsFolder')}</span>
              <span className="truncate font-mono">{appInfo.claudeRoot}</span>
            </div>
            <div className="flex justify-between gap-2">
              <span>{t('settings.version')}</span>
              <span className="font-mono">{appInfo.version}</span>
            </div>
          </section>
        )}
      </div>
    </Modal>
  )
}

/** Managed local-model connector: endpoint + default model for new chats. The
 *  model list comes from the endpoint's /api/tags; when it's unreachable the
 *  field degrades to free text so a model can still be named ahead of time. */
function OllamaSection({
  settings,
  onChange
}: {
  settings: Settings
  onChange: (patch: Partial<Settings>) => void
}): JSX.Element {
  const t = useT()
  const [models, setModels] = useState<OllamaModelInfo[] | null>(null)
  const [unreachable, setUnreachable] = useState(false)
  const [busy, setBusy] = useState(false)
  const [url, setUrl] = useState(settings.ollamaUrl)

  const refresh = async (): Promise<void> => {
    if (!window.api.ollama) return
    setBusy(true)
    setUnreachable(false)
    try {
      setModels(await window.api.ollama.models())
    } catch {
      setModels(null)
      setUnreachable(true)
    } finally {
      setBusy(false)
    }
  }
  // Probe once when Settings opens; harmless when the endpoint is down.
  useEffect(() => {
    void refresh()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const commitUrl = (): void => {
    const v = url.trim().replace(/\/+$/, '')
    setUrl(v)
    if (v !== settings.ollamaUrl) {
      onChange({ ollamaUrl: v })
      // The list belongs to the previous endpoint — reprobe on the next tick,
      // after the setting landed in the main process.
      setTimeout(() => void refresh(), 300)
    }
  }

  return (
    <section>
      <h3 className="mb-2 font-display text-brass">{t('settings.ollama')}</h3>
      <p className="mb-2 px-1 text-xs text-muted-foreground">{t('settings.ollamaHint')}</p>
      <label className="mb-2 block">
        <span className="hud-label">{t('settings.ollamaUrl')}</span>
        <input
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          onBlur={commitUrl}
          onKeyDown={(e) => e.key === 'Enter' && commitUrl()}
          placeholder="http://localhost:11434"
          spellCheck={false}
          className="mt-1 w-full rounded-md border border-input bg-input/60 px-2.5 py-1.5 font-mono text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
      </label>
      <div className="flex items-end gap-2">
        <label className="min-w-0 flex-1">
          <span className="hud-label">{t('settings.ollamaModel')}</span>
          {models && models.length > 0 ? (
            <Select
              value={settings.ollamaModel}
              onChange={(v) => onChange({ ollamaModel: v })}
              options={[
                { value: '', label: t('settings.ollamaModelNone') },
                ...models.map((m) => ({ value: m.name, label: m.name, hint: ollamaHint(t, m) }))
              ]}
              ariaLabel={t('settings.ollamaModel')}
              className="mt-1 w-full font-mono text-xs"
            />
          ) : (
            <input
              value={settings.ollamaModel}
              onChange={(e) => onChange({ ollamaModel: e.target.value })}
              placeholder="qwen2.5:14b"
              spellCheck={false}
              className="mt-1 w-full rounded-md border border-input bg-input/60 px-2.5 py-1.5 font-mono text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          )}
        </label>
        <Button variant="outline" size="sm" className="gap-1.5" onClick={() => void refresh()} disabled={busy}>
          <RefreshCw className={cn('h-3.5 w-3.5', busy && 'animate-spin')} /> {t('settings.ollamaRefresh')}
        </Button>
      </div>
      {unreachable && <p className="mt-1.5 px-1 text-xs text-destructive">{t('settings.ollamaUnreachable')}</p>}
      <div className="mt-2">
        <Toggle label={t('settings.ollamaTools')} value={settings.ollamaTools} onChange={(v) => onChange({ ollamaTools: v })} />
        <p className="px-1 text-xs text-muted-foreground">{t('settings.ollamaToolsHint')}</p>
      </div>
    </section>
  )
}

function MobileAccessSection(): JSX.Element {
  const t = useT()
  const [status, setStatus] = useState<MobileStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const [claude, setClaude] = useState<ClaudeInfo | null>(null)
  const [claudeBusy, setClaudeBusy] = useState(false)

  const refreshClaude = (): void => {
    void window.api.mobile.claudeInfo().then(setClaude)
  }
  useEffect(refreshClaude, [])
  const doClaude = async (fn: 'claudeInstall' | 'claudeUpdate'): Promise<void> => {
    setClaudeBusy(true)
    try {
      await window.api.mobile[fn]()
    } finally {
      setClaudeBusy(false)
      refreshClaude()
    }
  }

  useEffect(() => {
    let alive = true
    const refresh = (): void => {
      void window.api.mobile.status().then((s) => {
        if (alive) setStatus(s)
      })
    }
    refresh()
    const id = window.setInterval(refresh, 2500)
    return () => {
      alive = false
      window.clearInterval(id)
    }
  }, [])

  const toggle = async (on: boolean): Promise<void> => {
    setBusy(true)
    try {
      setStatus(on ? await window.api.mobile.enable() : await window.api.mobile.disable())
    } finally {
      setBusy(false)
    }
  }

  const running = status?.running ?? false
  return (
    <section>
      <h3 className="mb-2 flex items-center gap-1.5 font-display text-brass">
        <Smartphone className="h-4 w-4" /> {t('mobile.title')}
      </h3>
      <p className="mb-2 text-xs text-muted-foreground">{t('mobile.desc')}</p>
      <div className={cn(busy && 'pointer-events-none opacity-60')}>
        <Toggle label={t('mobile.enable')} value={running} onChange={(v) => void toggle(v)} />
      </div>
      {running && status && (
        <div className="mt-3 space-y-3 rounded-md border border-border bg-background/40 p-3">
          {status.qrDataUrl && (
            <img src={status.qrDataUrl} alt="pairing QR" className="mx-auto h-44 w-44 rounded-md bg-white p-2" />
          )}
          <p className="text-center text-xs text-muted-foreground">{t('mobile.scan')}</p>
          {status.urls[0] && (
            <div className="break-all rounded bg-background/60 px-2 py-1 text-center font-mono text-[11px] text-primary">
              {status.urls[0]}
            </div>
          )}
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>{t('mobile.clients')}</span>
            <span className="font-mono text-foreground">{status.clients}</span>
          </div>
          <div className="text-xs text-muted-foreground">
            {status.interactive ? t('mobile.interactive') : t('mobile.readonly')}
          </div>
          <div className="flex items-center justify-between gap-2 border-t border-border/50 pt-2 text-xs">
            <span className="text-muted-foreground">
              {t('mobile.claude')}{' '}
              <span className="font-mono text-foreground">
                {claude ? (claude.found ? (claude.version ?? 'ok') : t('mobile.claudemissing')) : '…'}
              </span>
            </span>
            {claude && (
              <button
                disabled={claudeBusy}
                onClick={() => void doClaude(claude.found ? 'claudeUpdate' : 'claudeInstall')}
                className="shrink-0 rounded border border-border px-2 py-1 text-[11px] text-muted-foreground hover:bg-muted disabled:opacity-50"
              >
                {claudeBusy ? t('mobile.claudeworking') : claude.found ? t('mobile.claudeupdate') : t('mobile.claudeinstall')}
              </button>
            )}
          </div>
          <div className="flex items-center justify-between gap-2">
            <p className="text-[11px] text-primary/70">{t('mobile.warn')}</p>
            <button
              onClick={() => void window.api.mobile.rotate().then(setStatus)}
              className="flex shrink-0 items-center gap-1 rounded border border-border px-2 py-1 text-[11px] text-muted-foreground hover:bg-muted"
            >
              <RotateCcw className="h-3 w-3" /> {t('mobile.rotate')}
            </button>
          </div>
        </div>
      )}
    </section>
  )
}

function WireguardSection(): JSX.Element {
  const t = useT()
  const [open, setOpen] = useState(false)
  const [endpoint, setEndpoint] = useState('')
  const [port, setPort] = useState('51820')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<WireguardResult | null>(null)
  const [copied, setCopied] = useState(false)
  const [savedPath, setSavedPath] = useState<string | null>(null)

  const generate = async (): Promise<void> => {
    setBusy(true)
    setResult(null)
    setSavedPath(null)
    try {
      const r = await window.api.mobile.wireguard.generate({
        endpointHost: endpoint.trim(),
        listenPort: Number(port) || 51820
      })
      setResult(r)
    } finally {
      setBusy(false)
    }
  }
  const copyPc = async (): Promise<void> => {
    if (!result) return
    await window.api.clipboard.write(result.pcConfig)
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1500)
  }
  const savePc = async (): Promise<void> => {
    if (!result) return
    setSavedPath(await window.api.mobile.wireguard.saveConfig(result.pcConfig))
  }

  return (
    <section>
      <button onClick={() => setOpen((v) => !v)} className="flex w-full items-center gap-1.5 font-display text-brass">
        <Globe className="h-4 w-4" /> {t('wg.title')}
        <ChevronDown className={cn('ml-auto h-4 w-4 transition-transform', open && 'rotate-180')} />
      </button>
      {open && (
        <div className="mt-2 space-y-3">
          <p className="text-xs text-muted-foreground">{t('wg.desc')}</p>

          <div className="flex flex-wrap items-end gap-2">
            <label className="flex-1 text-[11px] text-muted-foreground">
              {t('wg.endpoint')}
              <input
                value={endpoint}
                onChange={(e) => setEndpoint(e.target.value)}
                placeholder="mon-ddns.exemple.com"
                className="mt-0.5 w-full rounded border border-border bg-background px-2 py-1 font-mono text-xs text-foreground"
              />
            </label>
            <label className="w-20 text-[11px] text-muted-foreground">
              {t('wg.port')}
              <input
                value={port}
                onChange={(e) => setPort(e.target.value.replace(/\D/g, ''))}
                inputMode="numeric"
                className="mt-0.5 w-full rounded border border-border bg-background px-2 py-1 font-mono text-xs text-foreground"
              />
            </label>
            <Button size="sm" disabled={busy || !endpoint.trim()} onClick={() => void generate()}>
              {busy ? t('wg.generating') : t('wg.generate')}
            </Button>
          </div>

          {result && (
            <div className="space-y-4 rounded-md border border-border bg-background/40 p-3">
              {/* Step 1: phone WireGuard config */}
              <div className="space-y-1.5">
                <p className="text-xs font-semibold text-brass">{t('wg.step1')}</p>
                <p className="text-[11px] text-muted-foreground">{t('wg.step1desc')}</p>
                <img src={result.phoneConfigQr} alt="WireGuard config QR" className="mx-auto h-44 w-44 rounded-md bg-white p-2" />
              </div>

              {/* Step 2: PC config + port-forward */}
              <div className="space-y-1.5 border-t border-border/50 pt-3">
                <p className="text-xs font-semibold text-brass">{t('wg.step2')}</p>
                <p className="text-[11px] text-muted-foreground">{t('wg.step2desc')}</p>
                <div className="flex gap-2">
                  <button
                    onClick={() => void copyPc()}
                    className="flex items-center gap-1 rounded border border-border px-2 py-1 text-[11px] text-muted-foreground hover:bg-muted"
                  >
                    {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />} {t('wg.copyconf')}
                  </button>
                  <button
                    onClick={() => void savePc()}
                    className="flex items-center gap-1 rounded border border-border px-2 py-1 text-[11px] text-muted-foreground hover:bg-muted"
                  >
                    <FolderDown className="h-3 w-3" /> {t('wg.saveconf')}
                  </button>
                </div>
                {savedPath && <p className="break-all font-mono text-[10px] text-muted-foreground">{savedPath}</p>}
                <p className="text-[11px] text-primary/70">
                  {t('wg.portforward', { port: String(result.listenPort) })}
                </p>
              </div>

              {/* Step 3: Cogpit pairing over the tunnel */}
              <div className="space-y-1.5 border-t border-border/50 pt-3">
                <p className="text-xs font-semibold text-brass">{t('wg.step3')}</p>
                <p className="text-[11px] text-muted-foreground">{t('wg.step3desc')}</p>
                <img src={result.pairingQr} alt="Cogpit pairing QR" className="mx-auto h-44 w-44 rounded-md bg-white p-2" />
                <div className="break-all rounded bg-background/60 px-2 py-1 text-center font-mono text-[11px] text-primary">
                  {result.pairingUrl}
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  )
}

function Toggle({ label, value, onChange }: { label: string; value: boolean; onChange: (v: boolean) => void }): JSX.Element {
  return (
    <label className="flex cursor-pointer items-center justify-between rounded-md px-1 py-1.5 hover:bg-muted/50">
      <span>{label}</span>
      <button
        type="button"
        role="switch"
        aria-checked={value}
        onClick={() => onChange(!value)}
        className={cn(
          'relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors',
          value ? 'border-primary/60 bg-primary' : 'border-border bg-muted'
        )}
      >
        <span
          className={cn(
            'inline-block h-3.5 w-3.5 rounded-full bg-white shadow-[0_1px_2px_rgb(0_0_0/0.55)] transition-transform',
            value ? 'translate-x-[18px]' : 'translate-x-0.5'
          )}
        />
      </button>
    </label>
  )
}
