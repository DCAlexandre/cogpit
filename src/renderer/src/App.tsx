import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { BookOpen, Loader2, Shuffle, Trash2, X, Play, Plus, Pin, Star, Pencil, FolderOpen, Code2, Eye, EyeOff, PanelRight } from 'lucide-react'
import type { AppInfo, ProjectSummary, ScanResult, Settings, SessionState, SessionSummary, TerminalTarget } from '@shared/types'
import { applyTheme, applyAppearance } from './lib/theme'
import { LocaleContext, resolveLocale, deviceLocale, translate, type TFunc } from './lib/i18n'
import { setFormatLocale } from './lib/format'
import { TopBar, type SortKey } from './components/TopBar'
import { Sidebar, type Filters } from './components/Sidebar'
import { SessionList } from './components/SessionList'
import { SessionPanel } from './components/SessionPanel'
import { StatsBar } from './components/StatsBar'
import { SettingsModal } from './components/SettingsModal'
import { TrashModal } from './components/TrashModal'
import { NewSessionModal } from './components/NewSessionModal'
import { ConnectorPickModal } from './components/ConnectorPickModal'
import { TerminalDock, type OpenTerminal } from './components/TerminalDock'
import { BootSequence } from './components/BootSequence'
import { RenameModal } from './components/RenameModal'
import { ProjectProfileModal } from './components/ProjectProfileModal'
import { RoutinesModal } from './components/RoutinesModal'
import { ContextMenu, type MenuItem } from './components/ui/context-menu'
import { Button } from './components/ui/button'

function basename(p: string): string {
  const parts = p.replace(/[\\/]+$/, '').split(/[\\/]/)
  return parts[parts.length - 1] || p
}

function toPayload(s: SessionSummary): { filePath: string; projectDir: string; title: string; cwd: string | null; sizeBytes: number } {
  return { filePath: s.filePath, projectDir: s.projectDir, title: s.displayTitle, cwd: s.cwd, sizeBytes: s.sizeBytes }
}

export default function App(): JSX.Element {
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null)
  const [settings, setSettings] = useState<Settings | null>(null)
  const [scan, setScan] = useState<ScanResult | null>(null)
  const [scanning, setScanning] = useState(false)

  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<SortKey>('updated')
  const [activeProject, setActiveProject] = useState<string | null>(null)
  const [filters, setFilters] = useState<Filters>({
    favoritesOnly: false,
    showAgents: false,
    showHidden: false,
    connector: null
  })

  const [selected, setSelected] = useState<SessionSummary | null>(null)
  const [checked, setChecked] = useState<Set<string>>(new Set())
  const [contentIds, setContentIds] = useState<Set<string> | null>(null)

  const [showSettings, setShowSettings] = useState(false)
  const [showTrash, setShowTrash] = useState(false)
  const [showRoutines, setShowRoutines] = useState(false)
  const [showNew, setShowNew] = useState(false)
  const [renaming, setRenaming] = useState<SessionSummary | null>(null)
  // Project whose universal AI profile is being edited, or null.
  const [profileFor, setProfileFor] = useState<ProjectSummary | null>(null)
  // Folder waiting for a connector choice (new-conversation picker), or null.
  const [connectorPick, setConnectorPick] = useState<string | null>(null)
  const [menu, setMenu] = useState<
    | { kind: 'session'; session: SessionSummary; x: number; y: number }
    | { kind: 'project'; project: ProjectSummary; x: number; y: number }
    | { kind: 'terminal'; term: OpenTerminal; x: number; y: number }
    | null
  >(null)

  // Open terminal sessions (parallel), shown in the bottom dock.
  const [terminals, setTerminals] = useState<OpenTerminal[]>([])
  const [activeTermKey, setActiveTermKey] = useState<string | null>(null)
  const [dockCollapsed, setDockCollapsed] = useState(false)
  // Keys whose TerminalView may mount (= pty spawned). On restore we warm only the
  // selected tab, then the rest one-by-one, so a session store doesn't spawn every
  // pty at once (that thundering herd froze the renderer). Only ever grows per tab
  // (except on close) — a warmed tab never un-warms, so its pty is never re-created.
  const [warmKeys, setWarmKeys] = useState<Set<string>>(() => new Set())
  // Sessions a phone has taken over: sessionId -> phone label. Their dock tab is
  // paused (pty killed, overlay shown); clearing one remounts the TerminalView,
  // which re-runs `claude --resume` and reloads the conversation.
  const [mobileControlled, setMobileControlled] = useState<Map<string, string>>(new Map())
  // Live per-session execution state (idle/working/waiting) from Claude Code hooks,
  // keyed by sessionId. Drives the status-LED colour in the dock session list.
  const [sessionStates, setSessionStates] = useState<Map<string, SessionState>>(new Map())
  const terminalsRef = useRef<OpenTerminal[]>([])
  terminalsRef.current = terminals
  const termCounter = useRef(0)
  const hydratedRef = useRef(false)
  const restoredRef = useRef(false)
  // Progressive restore pipeline: keys still waiting to warm up, read through a ref
  // so the warm set can stay plain state. A ref mirror of warmKeys lets the pump
  // skip tabs the user already selected (which warms them early).
  const warmKeysRef = useRef<Set<string>>(warmKeys)
  warmKeysRef.current = warmKeys
  const warmQueueRef = useRef<string[]>([])
  const warmTimerRef = useRef<ReturnType<typeof setTimeout>>()

  // Active locale: the explicit setting, or the device language when "auto".
  const locale = settings ? resolveLocale(settings.language) : deviceLocale()
  const t: TFunc = (key, params) => translate(locale, key, params)
  useEffect(() => {
    setFormatLocale(locale)
    document.documentElement.lang = locale
  }, [locale])



  const rescan = useCallback(async () => {
    setScanning(true)
    try {
      const res = await window.api.scan()
      setScan(res)
      setSelected((cur) => (cur ? res.sessions.find((s) => s.id === cur.id) ?? null : null))
    } finally {
      setScanning(false)
    }
  }, [])

  // Initial load.
  useEffect(() => {
    window.api.info().then(setAppInfo)
    window.api.getSettings().then((s) => {
      setSettings(s)
      applyAppearance(s)
      setFilters((f) => ({ ...f, showAgents: s.showAgents, showHidden: s.showHidden }))
    })
    void rescan()
  }, [rescan])

  // Pull the next queued terminal into the warm set (mounts it → spawns its pty).
  // Skips tabs already warmed (e.g. the user selected one out of turn) and tabs that
  // were closed meanwhile. Arms a safety timeout so a tab that never reports ready
  // (wedged pty backend) can't stall the whole queue.
  const warmNext = useCallback(() => {
    clearTimeout(warmTimerRef.current)
    let key: string | undefined
    const live = terminalsRef.current
    while (warmQueueRef.current.length) {
      const k = warmQueueRef.current.shift() as string
      if (!warmKeysRef.current.has(k) && live.some((term) => term.key === k)) {
        key = k
        break
      }
    }
    if (!key) return
    const next = key
    setWarmKeys((cur) => (cur.has(next) ? cur : new Set(cur).add(next)))
    warmTimerRef.current = setTimeout(warmNext, 6000)
  }, [])

  // A warmed tab finished spawning its pty → load the next queued one, after a short
  // grace so its TUI can paint before we fire off the next (heavy) spawn.
  const onTerminalReady = useCallback(() => {
    if (!warmQueueRef.current.length) return
    clearTimeout(warmTimerRef.current)
    warmTimerRef.current = setTimeout(warmNext, 300)
  }, [warmNext])

  // Restore the dock terminals persisted from a previous run/reload (sleep wipes the
  // renderer and closes every tab). Runs once, after the first scan + app info are in —
  // we need the session list to rebuild "resume" targets. Re-spawns the ptys, so a
  // resumed tab re-runs `claude --resume <id>` and the conversation comes back.
  useEffect(() => {
    if (restoredRef.current || !scan || !appInfo) return
    restoredRef.current = true
    // No pty backend, or an older/desynced preload without the terminals bridge:
    // nothing to restore, but still allow future saves once the bridge is present.
    if (!appInfo.pty.available || !window.api.terminals) {
      hydratedRef.current = true
      return
    }
    window.api.terminals.get().then(async (state) => {
      const rebuilt: OpenTerminal[] = []
      for (const pt of state.list) {
        if (pt.kind === 'resume') {
          const session = scan.sessions.find((s) => s.id === pt.sessionId)
          if (!session) continue // session gone → drop the tab
          rebuilt.push({ key: pt.key, target: { kind: 'resume', session }, title: pt.title, sessionId: pt.sessionId })
        } else {
          // Restored "new" tab: re-runs plain `claude`, which will mint a fresh
          // conversation. Stamp openedAt = now so promotion only ever adopts that
          // new one, never a pre-sleep session living in the same folder.
          rebuilt.push({ key: pt.key, target: { kind: 'new', cwd: pt.cwd }, title: pt.title, openedAt: Date.now() })
        }
      }
      if (rebuilt.length) {
        await window.api.pty.killAll?.() // drop ptys orphaned by the previous renderer instance
        termCounter.current = rebuilt.reduce((m, t) => Math.max(m, Number(t.key.replace('term-', '')) || 0), 0)
        const activeKey = rebuilt.some((t) => t.key === state.activeKey) ? (state.activeKey as string) : rebuilt[0].key
        setTerminals(rebuilt)
        setActiveTermKey(activeKey)
        // Warm the selected tab now and queue the rest to load one-by-one. Restoring
        // every pty at once made the app hang ("not responding") on wake/start.
        setWarmKeys(new Set([activeKey]))
        // Managed chat tabs never spawn a pty — no point queuing them for warm-up
        // (they'd stall the queue waiting for an onReady that never comes).
        warmQueueRef.current = rebuilt
          .filter((t) => !(t.target.kind === 'resume' && t.target.session?.connectorId === 'ollama'))
          .map((t) => t.key)
          .filter((k) => k !== activeKey)
        warmTimerRef.current = setTimeout(warmNext, 6000) // safety net if the first tab never signals ready
      }
      hydratedRef.current = true
    })
    // warmNext is a stable useCallback; restoredRef guards against a second run.
  }, [scan, appInfo, warmNext])

  // Persist the open dock terminals so they survive a renderer reload / app restart.
  useEffect(() => {
    if (!hydratedRef.current || !window.api.terminals) return
    void window.api.terminals.save({
      list: terminals.map((term) => ({
        key: term.key,
        kind: term.target.kind,
        sessionId: term.sessionId,
        cwd: term.target.cwd,
        title: term.title
      })),
      activeKey: activeTermKey
    })
  }, [terminals, activeTermKey])

  // Link a "new" dock tab to the conversation Claude actually created in it.
  // A "Nouvelle" tab runs plain `claude`, which mints a fresh session whose id we
  // don't know up front — so on its own that tab can never resume. Once the new
  // conversation surfaces in a scan, adopt it (promote new → resume): record the
  // sessionId and flip the target, so persistence stores the id and a later restore
  // (e.g. the renderer reloading after the PC wakes from sleep) re-runs
  // `claude --resume <id>` instead of a blank `claude` in the folder. The `key` is
  // unchanged, so the running pty is NOT re-created — we only update metadata.
  //
  // Matching has no pty↔session link, so it's a heuristic: same cwd, the tab opened
  // before the conversation was born. The tie-break is the subtle part. When several
  // blank tabs sit in the same folder (classic case: one left over from a previous
  // run + the one you just opened), the conversation must go to the tab you actually
  // typed in — the MOST RECENTLY opened eligible tab — not the oldest. We assign
  // newest conversations first so each claims its closest tab, and a stale blank tab
  // can never steal the live/working state from the tab you just started.
  useEffect(() => {
    if (!scan) return
    const cur = terminalsRef.current
    // Blank "new" tabs still waiting to adopt a conversation.
    const pending = cur.filter((term) => !term.sessionId && term.target.kind === 'new' && !!term.target.cwd)
    if (pending.length === 0) return

    const owned = new Set(cur.map((term) => term.sessionId).filter(Boolean) as string[])
    // Conversations no tab owns yet, newest first (so the newest gets first pick).
    // A blank "new" tab may only adopt a conversation from ITS OWN connector
    // (a managed Ollama chat born in the same folder must never steal one, and a
    // gemini tab must not grab a claude conversation).
    const tabConnector = (term: OpenTerminal): string => term.target.connectorId ?? 'claude-code'
    const fresh = scan.sessions
      .filter((s) => !!s.cwd && s.connectorId !== 'ollama' && !owned.has(s.id))
      .map((s) => ({ s, born: s.createdAt ? Date.parse(s.createdAt) : NaN }))
      .filter(({ born }) => Number.isFinite(born))
      .sort((a, b) => b.born - a.born)

    const SKEW = 10_000 // a tab opened just after the session's first line still counts
    const adopt = new Map<string, SessionSummary>() // tab.key -> session
    const takenTabs = new Set<string>()
    for (const { s, born } of fresh) {
      let pick: OpenTerminal | null = null
      for (const term of pending) {
        if (takenTabs.has(term.key) || term.target.cwd !== s.cwd || tabConnector(term) !== s.connectorId) continue
        const opened = term.openedAt ?? 0
        if (opened - SKEW > born) continue // tab opened well after the session → not it
        if (!pick || opened > (pick.openedAt ?? 0)) pick = term // most recently opened wins
      }
      if (pick) {
        takenTabs.add(pick.key)
        adopt.set(pick.key, s)
      }
    }
    if (adopt.size === 0) return

    const next = cur.map((term) => {
      const s = adopt.get(term.key)
      if (!s) return term
      window.api.log('info', 'terminal', 'promote new→resume', { key: term.key, sessionId: s.id, cwd: term.target.cwd })
      return { ...term, sessionId: s.id, title: s.displayTitle, target: { kind: 'resume' as const, session: s } }
    })
    setTerminals(next)
  }, [scan])

  // Re-apply the theme when the OS scheme changes and we're following the system.
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = (): void => {
      if (settings?.theme === 'system') applyTheme('system')
    }
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [settings?.theme])

  // Live refresh when the Claude folder changes.
  useEffect(
    () =>
      window.api.onSessionsChanged(() => {
        window.api.log('debug', 'watcher', 'rescan from folder change')
        void rescan()
      }),
    [rescan]
  )

  // Deep full-text search in conversation content (debounced), merged with the
  // instant metadata match below.
  useEffect(() => {
    const q = query.trim()
    if (!q) {
      setContentIds(null)
      return
    }
    const t = setTimeout(() => {
      window.api.contentSearch(q).then((ids) => setContentIds(new Set(ids)))
    }, 180)
    return () => clearTimeout(t)
  }, [query])

  const patchSettings = useCallback(
    (patch: Partial<Settings>) => {
      setSettings((cur) => {
        const next = cur ? { ...cur, ...patch } : cur
        if (next) applyAppearance(next)
        return next
      })
      const saved = window.api.setSettings(patch)
      if (patch.showAgents !== undefined || patch.showHidden !== undefined) {
        setFilters((f) => ({
          ...f,
          showAgents: patch.showAgents ?? f.showAgents,
          showHidden: patch.showHidden ?? f.showHidden
        }))
      }
      // Toggling connectors changes what the main process scans and offers —
      // refresh both once the setting has landed there.
      if (patch.disabledConnectors !== undefined) {
        void saved.then(async () => {
          setAppInfo(await window.api.info())
          await rescan()
        })
      } else {
        void saved
      }
    },
    [rescan]
  )

  const onFilterChange = useCallback(
    (patch: Partial<Filters>) => {
      setFilters((f) => ({ ...f, ...patch }))
      if (patch.showAgents !== undefined) void window.api.setSettings({ showAgents: patch.showAgents })
      if (patch.showHidden !== undefined) void window.api.setSettings({ showHidden: patch.showHidden })
    },
    []
  )

  const patchSession = useCallback((id: string, patch: Partial<SessionSummary>) => {
    setScan((cur) =>
      cur ? { ...cur, sessions: cur.sessions.map((s) => (s.id === id ? { ...s, ...patch } : s)) } : cur
    )
    setSelected((cur) => (cur && cur.id === id ? { ...cur, ...patch } : cur))
    // A rename must also follow the live session into the dock. The dock tab keeps
    // its own title (captured at open time + persisted), so without this the tile
    // keeps the old name after a rename while the list/panel update. See TerminalDock.
    if (patch.displayTitle !== undefined) {
      setTerminals((cur) =>
        cur.map((term) => (term.sessionId === id ? { ...term, title: patch.displayTitle as string } : term))
      )
    }
  }, [])

  const removeLocally = useCallback((ids: Set<string>) => {
    setScan((cur) => (cur ? { ...cur, sessions: cur.sessions.filter((s) => !ids.has(s.id)) } : cur))
    setSelected((cur) => (cur && ids.has(cur.id) ? null : cur))
    setChecked(new Set())
  }, [])

  const effectiveIntegrated = !!appInfo?.pty.available && settings?.terminalMode === 'integrated'
  const ideName = appInfo?.ide.cursor ? 'Cursor' : appInfo?.ide.code ? 'VS Code' : null

  const openTerminal = useCallback((target: TerminalTarget, title: string, sessionId?: string) => {
    const cur = terminalsRef.current
    if (sessionId) {
      const existing = cur.find((t) => t.sessionId === sessionId)
      if (existing) {
        setActiveTermKey(existing.key)
        setDockCollapsed(false)
        return
      }
    }
    const key = `term-${++termCounter.current}`
    setTerminals([...cur, { key, target, title, sessionId, openedAt: Date.now() }])
    setActiveTermKey(key)
    setWarmKeys((w) => new Set(w).add(key)) // a tab the user just opened loads now
    setDockCollapsed(false)
  }, [])

  const activateTerminal = useCallback((key: string) => {
    setActiveTermKey(key)
    setDockCollapsed(false)
    // Selecting a still-queued tab jumps it to the front — load it immediately.
    setWarmKeys((w) => (w.has(key) ? w : new Set(w).add(key)))
  }, [])

  const closeTerminal = useCallback((key: string) => {
    const cur = terminalsRef.current
    const idx = cur.findIndex((t) => t.key === key)
    const next = cur.filter((t) => t.key !== key)
    setTerminals(next)
    warmQueueRef.current = warmQueueRef.current.filter((k) => k !== key)
    setWarmKeys((w) => {
      if (!w.has(key)) return w
      const n = new Set(w)
      n.delete(key)
      return n
    })
    setActiveTermKey((active) => {
      if (active !== key) return active
      if (next.length === 0) return null
      return next[Math.min(idx, next.length - 1)].key
    })
  }, [])

  // Drag & drop tab reorder. Keys are stable, so moving an item in the array never
  // unmounts a TerminalView → the ptys keep running.
  const reorderTerminals = useCallback((fromKey: string, toKey: string) => {
    setTerminals((cur) => {
      const from = cur.findIndex((term) => term.key === fromKey)
      const to = cur.findIndex((term) => term.key === toKey)
      if (from === -1 || to === -1 || from === to) return cur
      const next = [...cur]
      const [moved] = next.splice(from, 1)
      next.splice(to, 0, moved)
      return next
    })
  }, [])

  const resume = useCallback(
    async (s: SessionSummary) => {
      window.api.log('info', 'resume', s.id, { integrated: effectiveIntegrated, project: s.projectName })
      // Managed conversations (Ollama) have no CLI: "resuming" one is always the
      // in-dock chat view, never a terminal (integrated or external).
      if (s.connectorId === 'ollama' || effectiveIntegrated) {
        openTerminal({ kind: 'resume', session: s }, s.displayTitle, s.id)
        return
      }
      const res = await window.api.openExternal({ kind: 'resume', session: s })
      if (!res.ok) {
        window.api.log('error', 'resume', 'external terminal launch failed', { id: s.id })
        alert(t('app.terminalOpenFailed'))
      }
    },
    [effectiveIntegrated, openTerminal]
  )

  const launchNew = useCallback(
    (cwd: string, connectorId?: string) => {
      window.api.log('info', 'new-session', cwd, { integrated: effectiveIntegrated, connectorId })
      if (effectiveIntegrated) openTerminal({ kind: 'new', cwd, connectorId }, basename(cwd))
      else void window.api.openExternal({ kind: 'new', cwd, connectorId })
    },
    [effectiveIntegrated, openTerminal]
  )

  // New managed conversation with a local model: per-conversation choice from
  // the picker, falling back to the Settings default. The main process creates
  // the store file, then the dock opens its chat tab right away (the target
  // carries a synthetic session so chat doesn't wait for the next scan).
  const launchOllama = useCallback(
    async (cwd: string, chosenModel?: string) => {
      const model = (chosenModel ?? settings?.ollamaModel ?? '').trim()
      if (!model) {
        alert(t('app.ollamaNoModel'))
        return
      }
      try {
        const res = await window.api.ollama?.newChat(cwd, model)
        if (!res) return
        window.api.log('info', 'new-ollama-chat', cwd, { model, sessionId: res.sessionId })
        const now = new Date().toISOString()
        const s: SessionSummary = {
          id: res.sessionId,
          filePath: res.filePath,
          projectDir: 'sessions',
          cwd,
          projectName: basename(cwd),
          title: model,
          titleSource: 'none',
          gitBranch: null,
          version: model,
          messageCount: 0,
          createdAt: now,
          updatedAt: now,
          sizeBytes: 0,
          isAgent: false,
          resumable: true,
          firstPrompt: null,
          usage: {
            inputTokens: 0,
            outputTokens: 0,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            totalTokens: 0,
            costUsd: null,
            models: [model]
          },
          displayTitle: model,
          projectKey: cwd,
          connectorId: 'ollama'
        }
        openTerminal({ kind: 'resume', session: s }, s.displayTitle, s.id)
        void rescan()
      } catch (e) {
        window.api.log('error', 'new-ollama-chat', 'failed', { err: String(e) })
        alert(t('app.ollamaCreateFailed'))
      }
    },
    [settings, openTerminal, rescan, t]
  )

  // New UNIVERSAL conversation (multi-engine, phase 2): the main process creates
  // the store, the dock opens its chat tab with a synthetic session summary.
  const launchUni = useCallback(
    async (cwd: string, engine: 'claude-code' | 'ollama', model?: string | null) => {
      try {
        const res = await window.api.uni?.create({ cwd, engine, model })
        if (!res) return
        window.api.log('info', 'new-uni-chat', cwd, { engine, model, sessionId: res.sessionId })
        const now = new Date().toISOString()
        const label = engine === 'ollama' ? (model ?? settings?.ollamaModel ?? 'ollama') : 'claude'
        const s: SessionSummary = {
          id: res.sessionId,
          filePath: res.filePath,
          projectDir: 'sessions',
          cwd,
          projectName: basename(cwd),
          title: t('chat.uniTitle'),
          titleSource: 'none',
          gitBranch: null,
          version: label,
          messageCount: 0,
          createdAt: now,
          updatedAt: now,
          sizeBytes: 0,
          isAgent: false,
          resumable: true,
          firstPrompt: null,
          usage: {
            inputTokens: 0,
            outputTokens: 0,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            totalTokens: 0,
            costUsd: null,
            models: []
          },
          displayTitle: t('chat.uniTitle'),
          projectKey: cwd,
          connectorId: 'cogpit-chat'
        }
        openTerminal({ kind: 'resume', session: s }, s.displayTitle, s.id)
        void rescan()
      } catch (e) {
        window.api.log('error', 'new-uni-chat', 'failed', { err: String(e) })
        alert(t('app.ollamaCreateFailed'))
      }
    },
    [settings, openTerminal, rescan, t]
  )

  // Handoff: continue an existing (usually limit-hit) session in a universal
  // conversation seeded with a local-model summary of its transcript.
  const handoffSession = useCallback(
    async (s: SessionSummary) => {
      try {
        const res = await window.api.uni?.handoff({ filePath: s.filePath, cwd: s.cwd, title: s.displayTitle })
        if (!res) return
        const synthetic: SessionSummary = {
          ...s,
          id: res.sessionId,
          filePath: res.filePath,
          connectorId: 'cogpit-chat',
          title: t('chat.uniTitle'),
          displayTitle: `⇄ ${s.displayTitle}`,
          resumable: true,
          isAgent: false
        }
        openTerminal({ kind: 'resume', session: synthetic }, synthetic.displayTitle, synthetic.id)
        void rescan()
      } catch (e) {
        window.api.log('error', 'handoff', 'failed', { err: String(e) })
        alert(t('menu.handoffFailed'))
      }
    },
    [openTerminal, rescan, t]
  )

  // Connectors a new conversation can start on: enabled in Settings AND able to
  // launch here (CLI on PATH / managed engine). Claude is the floor fallback.
  const launchableConnectors = useMemo(
    () => (appInfo?.connectors ?? []).filter((c) => c.enabled && c.launchable),
    [appInfo]
  )

  /** Run a new conversation in `cwd` with a specific connector (+ model for
   *  Ollama, + starting engine for a universal conversation). */
  const launchWith = useCallback(
    (connectorId: string, cwd: string, model?: string, engine?: 'claude-code' | 'ollama') => {
      if (connectorId === 'cogpit-chat') void launchUni(cwd, engine ?? 'ollama', model ?? null)
      else if (connectorId === 'ollama') void launchOllama(cwd, model)
      else launchNew(cwd, connectorId)
    },
    [launchNew, launchOllama, launchUni]
  )

  /** Entry point for every "New conversation": asks which CLI when several are
   *  usable, launches straight away when only one is. */
  const startNew = useCallback(
    (cwd: string) => {
      if (launchableConnectors.length > 1) {
        setConnectorPick(cwd)
        return
      }
      launchWith(launchableConnectors[0]?.id ?? 'claude-code', cwd)
    },
    [launchableConnectors, launchWith]
  )

  const liveIds = useMemo(
    () => new Set(terminals.map((t) => t.sessionId).filter(Boolean) as string[]),
    [terminals]
  )

  // Tell the mobile bridge which sessions are open in the dock, so it can hand
  // control back and forth (single-writer per session). Optional-chained so an
  // older/desynced preload (e.g. after a dev HMR) degrades gracefully instead of
  // crashing the whole App on mount (which otherwise reload-loops).
  useEffect(() => {
    window.api.mobile.setLiveSessions?.([...liveIds])
  }, [liveIds])

  // A phone took a session over (pause its tab) or the desktop reclaimed it
  // (clear → the TerminalView remounts and re-runs `claude --resume`).
  useEffect(
    () =>
      window.api.mobile.onControl?.((e) => {
        setMobileControlled((cur) => {
          const next = new Map(cur)
          if (e.controlledBy === 'mobile') next.set(e.sessionId, e.device ?? 'mobile')
          else next.delete(e.sessionId)
          return next
        })
      }),
    []
  )

  // Live session-state updates from the main process (Claude Code hooks).
  // Optional-chained: an older/desynced preload without the bridge just never fires.
  useEffect(
    () =>
      window.api.onSessionState?.((e) => {
        setSessionStates((cur) => {
          if (cur.get(e.sessionId) === e.state) return cur
          const next = new Map(cur)
          next.set(e.sessionId, e.state)
          return next
        })
      }),
    []
  )

  // Desktop "Reprendre": tell the bridge to release the phone, then clear locally
  // so the tab reloads immediately.
  const reclaimSession = useCallback((sessionId: string) => {
    window.api.mobile.reclaim?.(sessionId)
    setMobileControlled((cur) => {
      if (!cur.has(sessionId)) return cur
      const next = new Map(cur)
      next.delete(sessionId)
      return next
    })
    // Make sure its tab is warm so clearing the pause actually remounts the terminal
    // (a tab taken over before it reached its turn in the restore queue is still cold).
    const term = terminalsRef.current.find((t) => t.sessionId === sessionId)
    if (term) {
      warmQueueRef.current = warmQueueRef.current.filter((k) => k !== term.key)
      setWarmKeys((w) => (w.has(term.key) ? w : new Set(w).add(term.key)))
    }
  }, [])

  const trashOne = useCallback(
    async (s: SessionSummary) => {
      window.api.log('info', 'trash', s.id, { project: s.projectName })
      await window.api.trashSession(toPayload(s))
      removeLocally(new Set([s.id]))
    },
    [removeLocally]
  )

  const trashChecked = useCallback(async () => {
    if (!scan) return
    const targets = scan.sessions.filter((s) => checked.has(s.id))
    for (const s of targets) await window.api.trashSession(toPayload(s))
    removeLocally(new Set(targets.map((s) => s.id)))
  }, [scan, checked, removeLocally])

  const deleteOne = useCallback(
    async (s: SessionSummary) => {
      if (settings?.confirmPermanentDelete && !window.confirm(t('app.confirmDelete', { title: s.displayTitle }))) return
      window.api.log('warn', 'delete', s.id, { file: s.filePath })
      await window.api.deletePermanent(s.filePath)
      removeLocally(new Set([s.id]))
    },
    [settings, removeLocally]
  )

  const hideProject = useCallback(
    (key: string) => {
      void window.api.setProjectHidden(key, true)
      setScan((cur) =>
        cur ? { ...cur, projects: cur.projects.map((p) => (p.key === key ? { ...p, hidden: true } : p)) } : cur
      )
      if (activeProject === key) setActiveProject(null)
    },
    [activeProject]
  )

  const revealProject = useCallback((key: string) => {
    void window.api.setProjectHidden(key, false)
    setScan((cur) =>
      cur ? { ...cur, projects: cur.projects.map((p) => (p.key === key ? { ...p, hidden: false } : p)) } : cur
    )
  }, [])

  const setCustomFlag = useCallback(
    (s: SessionSummary, key: 'pinned' | 'favorite') => {
      const next = !s[key]
      void window.api.setCustom(s.id, { [key]: next })
      patchSession(s.id, { [key]: next })
    },
    [patchSession]
  )

  const renameSession = useCallback(
    (s: SessionSummary, title: string) => {
      void window.api.setCustom(s.id, { customTitle: title || null })
      patchSession(s.id, { customTitle: title || null, displayTitle: title || s.title })
    },
    [patchSession]
  )

  const trashProject = useCallback(
    async (p: ProjectSummary) => {
      const targets = (scan?.sessions ?? []).filter((s) => s.projectKey === p.key)
      if (targets.length === 0) return
      if (!window.confirm(t('app.confirmTrashProject', { count: targets.length, name: p.name }))) return
      for (const s of targets) await window.api.trashSession(toPayload(s))
      removeLocally(new Set(targets.map((s) => s.id)))
    },
    [scan, removeLocally]
  )

  // Stable context-menu openers: the big list components are memo()'d, so the
  // props they receive must keep their identity between re-renders (opening the
  // menu triggers a full App render — these keep the lists out of it).
  const openProjectMenu = useCallback(
    (p: ProjectSummary, x: number, y: number) => setMenu({ kind: 'project', project: p, x, y }),
    []
  )
  const openSessionMenu = useCallback(
    (s: SessionSummary, x: number, y: number) => setMenu({ kind: 'session', session: s, x, y }),
    []
  )

  const toggleCheck = useCallback((id: string) => {
    setChecked((cur) => {
      const next = new Set(cur)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }, [])

  const hiddenKeys = useMemo(
    () => new Set((scan?.projects ?? []).filter((p) => p.hidden).map((p) => p.key)),
    [scan]
  )

  // Matches every active filter EXCEPT the selected project — so the sidebar can
  // count/show which projects still have matches regardless of the current selection.
  const baseMatch = useCallback(
    (s: SessionSummary): boolean => {
      if (!filters.showAgents && s.isAgent) return false
      if (!filters.showHidden && s.hidden) return false
      if (!filters.showHidden && hiddenKeys.has(s.projectKey)) return false
      if (filters.favoritesOnly && !s.favorite) return false
      if (filters.connector && s.connectorId !== filters.connector) return false
      const needle = query.trim().toLowerCase()
      if (needle) {
        const hay = `${s.displayTitle} ${s.projectName} ${s.gitBranch ?? ''} ${s.firstPrompt ?? ''} ${s.cwd ?? ''}`.toLowerCase()
        if (!hay.includes(needle) && !(contentIds?.has(s.id) ?? false)) return false
      }
      return true
    },
    [filters, query, hiddenKeys, contentIds]
  )

  // Per-project counts under the current filters (drives sidebar counts + hiding).
  const projectCounts = useMemo(() => {
    const m = new Map<string, number>()
    for (const s of scan?.sessions ?? []) {
      if (baseMatch(s)) m.set(s.projectKey, (m.get(s.projectKey) ?? 0) + 1)
    }
    return m
  }, [scan, baseMatch])

  const totalFiltered = useMemo(
    () => [...projectCounts.values()].reduce((a, b) => a + b, 0),
    [projectCounts]
  )

  const visible = useMemo(() => {
    if (!scan) return []
    const list = scan.sessions.filter((s) => baseMatch(s) && (!activeProject || s.projectKey === activeProject))
    const cmp = (a: SessionSummary, b: SessionSummary): number => {
      const aLive = liveIds.has(a.id)
      const bLive = liveIds.has(b.id)
      if (aLive !== bLive) return aLive ? -1 : 1
      if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1
      switch (sort) {
        case 'created':
          return (b.createdAt ?? '').localeCompare(a.createdAt ?? '')
        case 'title':
          return a.displayTitle.localeCompare(b.displayTitle)
        case 'size':
          return b.sizeBytes - a.sizeBytes
        case 'messages':
          return b.messageCount - a.messageCount
        default:
          return (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '')
      }
    }
    return list.sort(cmp)
  }, [scan, baseMatch, activeProject, sort, liveIds])

  const sessionCwd = (s: SessionSummary): string | null =>
    s.cwd ?? (s.projectKey.startsWith('dir:') ? null : s.projectKey)

  // Project/folder label for a dock session: the resolved session's project name,
  // else the folder a "new" tab was opened in.
  const projectForTerm = (term: OpenTerminal): string | null => {
    if (term.sessionId) {
      const s = scan?.sessions.find((x) => x.id === term.sessionId)
      if (s) return s.projectName
    }
    return term.target.cwd ? basename(term.target.cwd) : null
  }

  const stateForTerm = (term: OpenTerminal): SessionState | undefined =>
    term.sessionId ? sessionStates.get(term.sessionId) : undefined

  // Chat context for a dock session: its transcript path + cwd, resolved from the
  // scan. A not-yet-adopted "new" tab has no session to resume, so chat shows a
  // "session not started" placeholder until it gets promoted.
  const chatInfoForTerm = (
    term: OpenTerminal
  ): { sessionId?: string; filePath?: string; cwd: string | null } | null => {
    if (term.sessionId) {
      const s = scan?.sessions.find((x) => x.id === term.sessionId)
      if (s) return { sessionId: s.id, filePath: s.filePath, cwd: s.cwd }
      // Not scanned yet (e.g. a just-created managed chat): the resume target
      // already carries the session — don't make the chat wait for a rescan.
      const ts = term.target.kind === 'resume' ? term.target.session : undefined
      if (ts) return { sessionId: ts.id, filePath: ts.filePath, cwd: ts.cwd }
    }
    return { cwd: term.target.cwd ?? null }
  }

  const menuItems = (): MenuItem[] => {
    if (!menu) return []
    if (menu.kind === 'terminal') {
      // A running "new" tab that hasn't adopted a conversation yet — no session
      // metadata, so offer the terminal-level actions only.
      const cwd = menu.term.target.cwd ?? null
      return [
        { label: t('menu.newConversation'), icon: <Plus className="h-3.5 w-3.5" />, onClick: () => cwd && startNew(cwd), disabled: !cwd },
        { separator: true },
        { label: t('menu.openFolder'), icon: <FolderOpen className="h-3.5 w-3.5" />, onClick: () => cwd && window.api.openPath(cwd), disabled: !cwd },
        ...(ideName ? [{ label: t('menu.openInIde'), icon: <Code2 className="h-3.5 w-3.5" />, onClick: () => cwd && window.api.openInIde(cwd), disabled: !cwd }] : []),
        { separator: true },
        { label: t('menu.closeTab'), icon: <X className="h-3.5 w-3.5" />, onClick: () => closeTerminal(menu.term.key) }
      ]
    }
    if (menu.kind === 'session') {
      const s = menu.session
      const cwd = sessionCwd(s)
      return [
        { label: t('menu.viewDetails'), icon: <PanelRight className="h-3.5 w-3.5" />, onClick: () => setSelected(s) },
        // Offer resume only when the owning CLI can reopen the conversation —
        // sub-agent transcripts (and Antigravity sessions without the agy
        // binary) stay preview-only.
        ...(s.resumable
          ? [{ label: t('menu.resume'), icon: <Play className="h-3.5 w-3.5" />, onClick: () => resume(s) }]
          : []),
        // Handoff: any readable transcript can seed a universal conversation
        // (continue the work on another engine with the context summarized).
        ...((s.connectorId ?? 'claude-code') !== 'cogpit-chat'
          ? [{ label: t('menu.handoff'), icon: <Shuffle className="h-3.5 w-3.5" />, onClick: () => void handoffSession(s) }]
          : []),
        { separator: true },
        { label: t('menu.rename'), icon: <Pencil className="h-3.5 w-3.5" />, onClick: () => setRenaming(s) },
        { label: s.pinned ? t('menu.unpin') : t('menu.pin'), icon: <Pin className="h-3.5 w-3.5" />, onClick: () => setCustomFlag(s, 'pinned') },
        { label: s.favorite ? t('menu.unfavorite') : t('menu.favorite'), icon: <Star className="h-3.5 w-3.5" />, onClick: () => setCustomFlag(s, 'favorite') },
        { separator: true },
        { label: t('menu.openFolder'), icon: <FolderOpen className="h-3.5 w-3.5" />, onClick: () => cwd && window.api.openPath(cwd), disabled: !cwd },
        ...(ideName ? [{ label: t('menu.openInIde'), icon: <Code2 className="h-3.5 w-3.5" />, onClick: () => cwd && window.api.openInIde(cwd), disabled: !cwd }] : []),
        { separator: true },
        { label: t('menu.trash'), icon: <Trash2 className="h-3.5 w-3.5" />, danger: true, onClick: () => trashOne(s) },
        { label: t('menu.deletePermanent'), icon: <Trash2 className="h-3.5 w-3.5" />, danger: true, onClick: () => deleteOne(s) }
      ]
    }
    const p = menu.project
    return [
      // One entry for every connector: the picker asks which CLI when several
      // are enabled (Ollama included — the old dedicated item merged into it).
      { label: t('menu.newConversation'), icon: <Plus className="h-3.5 w-3.5" />, onClick: () => p.cwd && startNew(p.cwd), disabled: !p.cwd },
      { label: t('menu.aiProfile'), icon: <BookOpen className="h-3.5 w-3.5" />, onClick: () => setProfileFor(p), disabled: !p.cwd },
      { separator: true },
      { label: t('menu.openFolder'), icon: <FolderOpen className="h-3.5 w-3.5" />, onClick: () => p.cwd && window.api.openPath(p.cwd), disabled: !p.cwd },
      ...(ideName ? [{ label: t('menu.openInIde'), icon: <Code2 className="h-3.5 w-3.5" />, onClick: () => p.cwd && window.api.openInIde(p.cwd as string), disabled: !p.cwd }] : []),
      { separator: true },
      {
        label: p.hidden ? t('menu.showProject') : t('menu.hideProject'),
        icon: p.hidden ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />,
        onClick: () => (p.hidden ? revealProject(p.key) : hideProject(p.key))
      },
      { label: t('menu.trashProject'), icon: <Trash2 className="h-3.5 w-3.5" />, danger: true, onClick: () => trashProject(p) }
    ]
  }

  if (!settings) {
    return (
      <div className="flex h-screen items-center justify-center bg-background text-muted-foreground">
        <Loader2 className="mr-2 h-5 w-5 animate-spin" /> {t('app.booting')}
      </div>
    )
  }

  return (
    <LocaleContext.Provider value={locale}>
    <div className="app-shell flex flex-col overflow-hidden bg-background">
      <div className="crt-overlay" aria-hidden />
      <BootSequence />
      <TopBar
        query={query}
        onQuery={setQuery}
        sort={sort}
        onSort={setSort}
        onNewSession={() => setShowNew(true)}
        onOpenSettings={() => setShowSettings(true)}
      />

      <div className="flex min-h-0 flex-1">
        <Sidebar
          projects={scan?.projects ?? []}
          counts={projectCounts}
          totalSessions={totalFiltered}
          activeProject={activeProject}
          filters={filters}
          connectors={(appInfo?.connectors ?? []).filter((c) => c.enabled)}
          onSelectProject={setActiveProject}
          onFilterChange={onFilterChange}
          onRevealProject={revealProject}
          onProjectContextMenu={openProjectMenu}
        />

        <main className="flex min-w-0 flex-1 flex-col">
          {checked.size > 0 && (
            <div className="flex items-center gap-2 border-b border-border bg-primary/10 px-4 py-1.5 text-sm">
              <span className="font-mono text-foreground">{t('app.selected', { count: checked.size })}</span>
              <div className="flex-1" />
              <Button size="sm" variant="destructive" className="gap-1.5" onClick={trashChecked}>
                <Trash2 className="h-3.5 w-3.5" /> {t('menu.trash')}
              </Button>
              <Button size="sm" variant="ghost" className="gap-1.5" onClick={() => setChecked(new Set())}>
                <X className="h-3.5 w-3.5" /> {t('app.cancel')}
              </Button>
            </div>
          )}

          <div className="min-h-0 flex-1 overflow-y-auto">
            {!scan ? (
              <div className="flex h-full items-center justify-center text-muted-foreground">
                <Loader2 className="mr-2 h-5 w-5 animate-spin" /> {t('app.scanning')}
              </div>
            ) : (
              <SessionList
                sessions={visible}
                groupBy={settings.groupByProject && !activeProject}
                selectedId={selected?.id ?? null}
                checked={checked}
                liveIds={liveIds}
                onOpen={setSelected}
                onToggleCheck={toggleCheck}
                onResume={resume}
                onTrash={trashOne}
                onHideProject={hideProject}
                onContextMenu={openSessionMenu}
              />
            )}
          </div>
        </main>

        {selected && (
          <div className="w-[460px] shrink-0">
            <SessionPanel
              session={selected}
              ideName={ideName}
              onClose={() => setSelected(null)}
              onResume={resume}
              onPatch={patchSession}
              onTrash={trashOne}
              onDelete={deleteOne}
            />
          </div>
        )}
      </div>

      {terminals.length > 0 && (
        <TerminalDock
          terminals={terminals}
          activeKey={activeTermKey}
          collapsed={dockCollapsed}
          onActivate={activateTerminal}
          onClose={closeTerminal}
          onReorder={reorderTerminals}
          onToggleCollapse={() => setDockCollapsed((c) => !c)}
          mobileControlled={mobileControlled}
          onReclaim={reclaimSession}
          warmKeys={warmKeys}
          onReady={onTerminalReady}
          projectFor={projectForTerm}
          stateFor={stateForTerm}
          chatMode={settings.chatMode}
          chatInfoFor={chatInfoForTerm}
          onContextMenu={(term, x, y) => {
            const s = term.sessionId ? scan?.sessions.find((x2) => x2.id === term.sessionId) : null
            if (s) setMenu({ kind: 'session', session: s, x, y })
            else setMenu({ kind: 'terminal', term, x, y })
          }}
        />
      )}

      <StatsBar stats={scan?.stats ?? { totalSessions: 0, totalAgents: 0, totalBytes: 0, projectCount: 0, lastActivity: null, totalCostUsd: 0, totalTokens: 0 }} />

      <SettingsModal
        open={showSettings}
        onClose={() => setShowSettings(false)}
        settings={settings}
        appInfo={appInfo}
        scanning={scanning}
        onChange={patchSettings}
        onRescan={() => void rescan()}
        onOpenTrash={() => {
          setShowSettings(false)
          setShowTrash(true)
        }}
        onOpenRoutines={() => {
          setShowSettings(false)
          setShowRoutines(true)
        }}
      />
      <TrashModal open={showTrash} onClose={() => setShowTrash(false)} onChanged={() => void rescan()} />
      <RoutinesModal open={showRoutines} onClose={() => setShowRoutines(false)} />
      <NewSessionModal
        open={showNew}
        onClose={() => setShowNew(false)}
        projects={scan?.projects ?? []}
        onLaunch={startNew}
      />
      <ConnectorPickModal
        open={connectorPick !== null}
        onClose={() => setConnectorPick(null)}
        cwd={connectorPick}
        connectors={launchableConnectors}
        defaultModel={settings.ollamaModel}
        onPick={(id, model, engine) => connectorPick && launchWith(id, connectorPick, model, engine)}
      />
      <RenameModal session={renaming} onClose={() => setRenaming(null)} onSave={renameSession} />
      <ProjectProfileModal
        project={profileFor}
        connectors={(appInfo?.connectors ?? []).filter((c) => c.enabled)}
        onClose={() => setProfileFor(null)}
      />
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menuItems()} onClose={() => setMenu(null)} />}
    </div>
    </LocaleContext.Provider>
  )
}
