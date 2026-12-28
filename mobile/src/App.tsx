import { useEffect, useRef, useState, type ChangeEvent, type ReactNode } from 'react'
import { connect, type Connection, type ConnState } from './lib/connection'
import { targetFromUrl, type Target } from './lib/target'
import { isNative, scanQr } from './lib/qr'
import type { Attachment, ActivityStep, ScanPayload } from './protocol/messages'
import type { SessionSummary, TranscriptMessage } from './protocol/types'
import { buildProjectTree, type ProjectTreeNode } from './lib/projectTree'
import { t, relTime, localeTag } from './lib/i18n'
import { Markdown } from './lib/markdown'
import { startDictation, voiceSupported, type Dictation } from './lib/speech'
import { notifyIfBackground } from './lib/notify'
import { capturePhoto } from './lib/camera'
import { biometricAvailable, biometricAuthenticate } from './lib/biometric'
import { onShareIntent, finishShareIntent, shareFlowDone, type SharedPayload } from './lib/share'
import {
  listDevices,
  lastDevice,
  deviceToTarget,
  upsertDevice,
  removeDevice,
  type SavedDevice
} from './lib/devices'
import {
  loadSettings,
  saveSettings,
  applyAppearance,
  modelId,
  type MobileSettings,
  type Palette,
  type Scale,
  type Language,
  type ChatMode,
  type ModelChoice
} from './lib/settings'

interface PermReq {
  id: string
  tool: string
  input: unknown
  title?: string
  detail?: string
}

/** Claude's live activity for one user turn: the steps streamed while it works,
 *  anchored at the message index where the turn started so it renders between the
 *  user's question and Claude's final answer. */
interface TurnActivity {
  id: number
  /** messages.length when the turn began */
  anchor: number
  steps: ActivityStep[]
  startedAt: number
  endedAt: number | null
}

/** A project and its (visible, sorted) conversations. */
interface Group {
  key: string
  name: string
  path: string | null
  sessions: SessionSummary[]
  lastActivity: string | null
}

// Belt-and-suspenders: hide the "[tool result]" placeholder lines even if the
// desktop bridge is an older build that still sends them.
const TOOL_RESULT_RE = /^\s*\[(tool result|résultat outil)\]\s*$/i
function cleanText(text: string): string {
  return text
    .split('\n')
    .filter((l) => !TOOL_RESULT_RE.test(l))
    .join('\n')
}

// Same belt for whole machine-to-machine turns (harness task notifications,
// hook reminders, slash-command echoes, the SDK's no-op marker): the adapter
// filters them PC-side since v0.3.1, this guards against an older desktop.
const MACHINE_MSG_RE =
  /^\s*(<(task-notification|system-reminder|command-name|command-message|command-args|command-contents|local-command-stdout|local-command-stderr)\b|\[Request interrupted|No response requested\.?\s*$)/i
function isMachineMessage(m: TranscriptMessage): boolean {
  return m.tools.length === 0 && MACHINE_MSG_RE.test(m.text)
}

// Keep attachments LAN-friendly; the bridge enforces the same cap defensively.
const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024

/** Read a picked File as base64 (strips the `data:<mime>;base64,` prefix). */
function readAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onerror = () => reject(new Error('read-failed'))
    r.onload = () => {
      const res = String(r.result ?? '')
      const comma = res.indexOf(',')
      resolve(comma >= 0 ? res.slice(comma + 1) : res)
    }
    r.readAsDataURL(file)
  })
}

function hostOf(wsUrl: string): string {
  try {
    return new URL(wsUrl).host
  } catch {
    return wsUrl
  }
}

function compareRecent(a: SessionSummary, b: SessionSummary): number {
  return (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '')
}

function hiddenProjectKeys(scan: ScanPayload): Set<string> {
  return new Set(scan.projects.filter((p) => p.hidden).map((p) => p.key))
}

/** Every conversation we surface on mobile: real sessions (no agents / hidden),
 *  most recent first. */
function visibleSessions(scan: ScanPayload): SessionSummary[] {
  const hidden = hiddenProjectKeys(scan)
  return scan.sessions
    .filter((s) => !s.isAgent && !s.hidden && !hidden.has(s.projectKey))
    .sort(compareRecent)
}

/** Can this conversation be DRIVEN from the phone? Managed chats (Ollama,
 *  universal) always; Claude sessions need the interaction engine; gemini/codex
 *  stay view-only. */
function drivableSession(s: SessionSummary, interactive: boolean): boolean {
  const c = s.connectorId ?? 'claude-code'
  return (
    c === 'ollama' ||
    c === 'cogpit-chat' ||
    (interactive && c === 'claude-code' && !s.isAgent && s.resumable !== false)
  )
}

/** Who answers in this conversation — drives every "X is working" label. */
function engineNameFor(s: SessionSummary): string {
  switch (s.connectorId ?? 'claude-code') {
    case 'ollama':
      return s.version || 'Ollama' // version carries the per-conversation model
    case 'cogpit-chat':
      return s.version === 'claude' ? 'Claude' : s.version || 'Multi'
    case 'gemini-cli':
      return 'Gemini'
    case 'codex-cli':
      return 'Codex'
    default:
      return 'Claude'
  }
}

/** A local model as the picker needs it (name + optional parameter size). */
interface OllamaModelDetail {
  name: string
  paramSize: string | null
}

/** What is this local model good for? Mirrors the desktop heuristic. */
function ollamaHintFor(m: OllamaModelDetail): string {
  const key = /code|coder/i.test(m.name)
    ? 'ollamahint.code'
    : !m.paramSize || !Number.isFinite(parseFloat(m.paramSize))
      ? 'ollamahint.unknown'
      : parseFloat(m.paramSize) < 7
        ? 'ollamahint.small'
        : parseFloat(m.paramSize) <= 20
          ? 'ollamahint.medium'
          : 'ollamahint.large'
  return m.paramSize ? `${m.paramSize} · ${t(key)}` : t(key)
}

/** Group conversations by project (like the desktop tree, flattened). Pinned
 *  conversations float to the top of each project, then most-recent-first. */
function buildGroups(scan: ScanPayload): Group[] {
  const hidden = hiddenProjectKeys(scan)
  const projById = new Map(scan.projects.map((p) => [p.key, p]))
  const byKey = new Map<string, Group>()
  for (const s of scan.sessions) {
    if (s.isAgent || s.hidden || hidden.has(s.projectKey)) continue
    let g = byKey.get(s.projectKey)
    if (!g) {
      const p = projById.get(s.projectKey)
      g = {
        key: s.projectKey,
        name: p?.name ?? s.projectName,
        path: p?.cwd ?? s.cwd ?? null,
        sessions: [],
        lastActivity: p?.lastActivity ?? null
      }
      byKey.set(s.projectKey, g)
    }
    g.sessions.push(s)
  }
  for (const g of byKey.values()) {
    g.sessions.sort((a, b) => {
      if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1
      return compareRecent(a, b)
    })
    if (!g.lastActivity) g.lastActivity = g.sessions[0]?.updatedAt ?? null
  }
  return [...byKey.values()].sort((a, b) => (b.lastActivity ?? '').localeCompare(a.lastActivity ?? ''))
}

export function App(): JSX.Element {
  const [target, setTarget] = useState<Target | null>(() => {
    const fromUrl = targetFromUrl(location.href)
    if (fromUrl) return fromUrl
    const last = lastDevice()
    return last ? deviceToTarget(last) : null
  })
  const [devices, setDevices] = useState<SavedDevice[]>(() => listDevices())
  const [deviceName, setDeviceName] = useState<string | undefined>(() => lastDevice()?.name)
  const [settings, setSettings] = useState<MobileSettings>(() => loadSettings())
  const [showSettings, setShowSettings] = useState(false)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [showDevices, setShowDevices] = useState(false)
  // New-conversation flow (FAB / per-project button): project → engine → model.
  const [newChat, setNewChat] = useState<NewChatState | null>(null)
  const [ollamaModels, setOllamaModels] = useState<OllamaModelDetail[] | null>(null)
  const [state, setState] = useState<ConnState>('connecting')
  const [info, setInfo] = useState<string | undefined>()
  const [scan, setScan] = useState<ScanPayload | null>(null)
  const [interactive, setInteractive] = useState(false)
  const [selectedProjectKey, setSelectedProjectKey] = useState<string | null>(null)
  const [selected, setSelected] = useState<SessionSummary | null>(null)
  const [messages, setMessages] = useState<TranscriptMessage[]>([])
  const [busy, setBusy] = useState(false)
  const [perm, setPerm] = useState<PermReq | null>(null)
  // Live-activity groups (one per user turn), fed by `busy`/`activity` messages.
  const [activities, setActivities] = useState<TurnActivity[]>([])
  // Who drives the open session: 'mobile' = us (PC paused), 'desktop' = the PC
  // reclaimed it (our next message takes control back), null = unknown/not contended.
  const [control, setControl] = useState<'mobile' | 'desktop' | null>(null)
  // Failover proposal for the open universal conversation (engine limit hit).
  const [limit, setLimit] = useState<{ engine: string; next: 'claude-code' | 'ollama' } | null>(null)
  // Session ids currently open in the desktop dock (pushed by the bridge).
  const [liveIds, setLiveIds] = useState<Set<string>>(new Set())
  const [attempt, setAttempt] = useState(0)
  // Long-press actions on a session row (rename / pin / favorite).
  const [actionsFor, setActionsFor] = useState<SessionSummary | null>(null)
  const [renameFor, setRenameFor] = useState<SessionSummary | null>(null)
  // Last full-text answer from the PC (`search` round-trip), echoed query included.
  const [searchHits, setSearchHits] = useState<{ query: string; ids: string[] } | null>(null)
  // Content shared from another Android app (share target), until routed.
  const [shared, setShared] = useState<SharedPayload | null>(null)
  // Payload to preload into the NEXT opened chat composer (cleared on close).
  const [prefill, setPrefill] = useState<SharedPayload | null>(null)
  // Biometric app lock: opt-in setting; start locked when enabled.
  const [locked, setLocked] = useState<boolean>(() => isNative() && loadSettings().biometricLock)
  const [bioAvail, setBioAvail] = useState(false)

  const connRef = useRef<Connection | null>(null)
  const selectedRef = useRef<SessionSummary | null>(null)
  selectedRef.current = selected
  // Live message count, so a turn can anchor its activity at the right spot even
  // from inside the WS message closure (where `messages` would be stale).
  const messagesRef = useRef<TranscriptMessage[]>([])
  messagesRef.current = messages
  const turnIdRef = useRef(0)
  // Texts we optimistically showed as our own bubble, to dedupe the tail echo.
  const pendingUserRef = useRef<string[]>([])
  // Mirrors `busy` for the message handler (turn-end notification edge detect).
  const busyRef = useRef(false)
  // Mirrors `settings` for the message handler (the WS closure would be stale).
  const settingsRef = useRef(settings)
  settingsRef.current = settings
  // Mirrors `locked` + "biometric prompt in flight" for native listeners.
  const lockedRef = useRef(locked)
  lockedRef.current = locked
  const promptingRef = useRef(false)
  // When the last biometric prompt ENDED: the prompt itself pauses the
  // activity, so its dismissal fires appStateChange(isActive) — without a
  // cooldown that event re-triggered a SECOND prompt right after the first.
  const promptEndedAtRef = useRef(0)

  const refreshDevices = (): void => setDevices(listDevices())

  const applySettings = (patch: Partial<MobileSettings>): void => {
    setSettings((cur) => {
      const next = { ...cur, ...patch }
      saveSettings(next)
      applyAppearance(next)
      // The locale is resolved once at module load, so a language change needs a
      // reload to take effect (the link auto-reconnects to the saved device).
      if (patch.language && patch.language !== cur.language) setTimeout(() => location.reload(), 150)
      return next
    })
  }
  const changeSettings = (patch: Partial<MobileSettings>): void => {
    // Enabling the biometric lock requires passing a biometric check first, so
    // nobody can lock themselves out on a device without working biometrics.
    if (patch.biometricLock === true) {
      void (async () => {
        if (!(await biometricAvailable())) return
        promptingRef.current = true
        const ok = await biometricAuthenticate(t('lock.reason'))
        promptingRef.current = false
        promptEndedAtRef.current = Date.now()
        if (ok) applySettings(patch)
      })()
      return
    }
    applySettings(patch)
  }

  const tryUnlock = async (): Promise<void> => {
    if (promptingRef.current) return
    promptingRef.current = true
    const ok = await biometricAuthenticate(t('lock.reason'))
    promptingRef.current = false
    promptEndedAtRef.current = Date.now()
    if (ok) {
      // Update the ref SYNCHRONOUSLY: the prompt's own dismissal fires
      // appStateChange(isActive) before React re-renders `locked` into the ref.
      lockedRef.current = false
      setLocked(false)
      return
    }
    // Honour the fail-open guarantee on every attempt, not just at mount: when
    // the OS has lost/locked-out biometrics entirely, don't trap the user in a
    // prompt-reject loop — open up (the data lives on the PC anyway).
    if (!(await biometricAvailable())) setLocked(false)
  }

  useEffect(() => {
    if (!target) return
    const conn = connect(target.wsUrl, target.pairing)
    connRef.current = conn
    conn.onState((s, i) => {
      setState(s)
      setInfo(i)
    })
    conn.onMessage((msg) => {
      switch (msg.t) {
        case 'hello':
          setInteractive(msg.interactive)
          if (msg.host) setDeviceName(msg.host)
          // Remember this desktop so the phone reconnects on the next launch.
          try {
            upsertDevice(target, msg.host)
            setDevices(listDevices())
          } catch {
            /* storage unavailable — stay functional for this session */
          }
          conn.send({ t: 'scan' })
          break
        case 'scan':
          setScan(msg.data)
          break
        case 'sessions-changed':
          conn.send({ t: 'scan' })
          break
        case 'transcript':
          if (msg.file === selectedRef.current?.filePath) setMessages(msg.messages)
          break
        case 'append':
          if (msg.file === selectedRef.current?.filePath) {
            const mm = msg.message
            if (mm.role === 'user') {
              const idx = pendingUserRef.current.indexOf(mm.text.trim())
              if (idx >= 0) {
                // our own message, already shown optimistically
                pendingUserRef.current.splice(idx, 1)
                break
              }
            }
            setMessages((prev) => [...prev, mm])
          }
          break
        case 'busy':
          // A finished turn (true → false) pings the user if the app is in the
          // background — mirrors the desktop's turn-end notification.
          if (!msg.busy && busyRef.current && settingsRef.current.notifyDone) {
            void notifyIfBackground(t('notif.done'), selectedRef.current?.displayTitle ?? '')
          }
          busyRef.current = msg.busy
          setBusy(msg.busy)
          if (msg.busy) {
            // New turn → open an activity group anchored after the question.
            setActivities((a) => [
              ...a,
              { id: ++turnIdRef.current, anchor: messagesRef.current.length, steps: [], startedAt: Date.now(), endedAt: null }
            ])
          } else {
            // Close the open group (stamps its duration).
            setActivities((a) => {
              const last = a[a.length - 1]
              if (!last || last.endedAt != null) return a
              return [...a.slice(0, -1), { ...last, endedAt: Date.now() }]
            })
          }
          break
        case 'activity':
          if (msg.file === selectedRef.current?.filePath) {
            setActivities((a) => {
              const last = a[a.length - 1]
              if (last && last.endedAt == null) {
                return [...a.slice(0, -1), { ...last, steps: [...last.steps, msg.step] }]
              }
              // A step before any open group — open one here.
              return [
                ...a,
                { id: ++turnIdRef.current, anchor: messagesRef.current.length, steps: [msg.step], startedAt: Date.now(), endedAt: null }
              ]
            })
          }
          break
        case 'ollama-models': {
          // Older desktops only send names — synthesize empty details then.
          const byName = new Map((msg.infos ?? []).map((m) => [m.name, m]))
          setOllamaModels(msg.models.map((name) => ({ name, paramSize: byName.get(name)?.paramSize ?? null })))
          break
        }
        case 'search':
          setSearchHits({ query: msg.query, ids: msg.ids })
          break
        case 'limit':
          setLimit({ engine: msg.engine, next: msg.next })
          break
        case 'started': {
          // Our freshly-created conversation got its identity: bind the open
          // chat to it and follow its live tail from now on.
          const cur = selectedRef.current
          if (cur && !cur.id && cur.cwd === msg.cwd) {
            setSelected({ ...cur, id: msg.sessionId, filePath: msg.file })
            pendingUserRef.current = [] // the subscribed transcript includes our message
            connRef.current?.send({ t: 'subscribe', file: msg.file })
          }
          break
        }
        case 'control':
          if (msg.file === selectedRef.current?.filePath) setControl(msg.controlledBy)
          break
        case 'live':
          setLiveIds(new Set(msg.sessionIds))
          break
        case 'permission':
          setPerm({ id: msg.id, tool: msg.tool, input: msg.input, title: msg.title, detail: msg.detail })
          break
        case 'event':
          if (msg.event.kind === 'error' && msg.event.text) {
            // surface interaction errors inline as a system bubble
            setMessages((m) => [...m, { role: 'system', text: `⚠ ${msg.event.text}`, timestamp: null, tools: [] }])
          }
          break
      }
    })
    return () => conn.close()
  }, [target, attempt])

  const openSession = (s: SessionSummary): void => {
    setSelected(s)
    setMessages([])
    setBusy(false)
    setPerm(null)
    setControl(null)
    setLimit(null)
    setActivities([])
    pendingUserRef.current = []
    connRef.current?.send({ t: 'subscribe', file: s.filePath })
  }
  // Open an EMPTY chat bound to a project only: the session is born on the PC
  // with the first message ('started' then binds id/file and subscribes).
  // `connectorId`/`version` carry the engine choice: claude (default) or a
  // managed Ollama chat with its per-conversation model.
  const openNewChat = (group: Group, engine?: { connectorId: 'ollama'; model: string }): void => {
    if (!group.path) return
    setSelected({
      id: '',
      filePath: '',
      projectDir: '',
      cwd: group.path,
      projectName: group.name,
      title: engine ? engine.model : t('new.chatTitle'),
      titleSource: 'none',
      gitBranch: null,
      version: engine?.model ?? null,
      messageCount: 0,
      createdAt: null,
      updatedAt: null,
      sizeBytes: 0,
      isAgent: false,
      firstPrompt: null,
      displayTitle: engine ? engine.model : t('new.chatTitle'),
      projectKey: group.key,
      connectorId: engine?.connectorId
    })
    setMessages([])
    setBusy(false)
    setPerm(null)
    setControl(null)
    setActivities([])
    pendingUserRef.current = []
  }
  const openNewOllamaChat = (group: Group, model: string): void => openNewChat(group, { connectorId: 'ollama', model })
  const closeChat = (): void => {
    connRef.current?.send({ t: 'unsubscribe' })
    setSelected(null)
    setMessages([])
    setActivities([])
    setControl(null)
    setLimit(null)
    setPrefill(null)
    pendingUserRef.current = []
  }
  // Failover accepted from the phone: re-run the last user turn on `next`.
  const continueOn = (next: 'claude-code' | 'ollama'): void => {
    const s = selectedRef.current
    if (!s) return
    setLimit(null)
    connRef.current?.send({
      t: 'send',
      file: s.filePath,
      sessionId: s.id,
      cwd: s.cwd,
      text: '',
      retry: true,
      engineOverride: next
    })
  }
  /** Rename / pin / favorite: persisted on the PC (userData), optimistic here —
   *  the PC's 'sessions-changed' re-syncs the real list right after.
   *  CONTRACT: `patch.title` maps to `customTitle` server-side (meta.setCustom),
   *  which the next scan folds into `displayTitle` — the phone never sees
   *  `customTitle` itself. Keep in sync with server.ts 'session-update'. */
  const updateSession = (s: SessionSummary, patch: { title?: string | null; pinned?: boolean; favorite?: boolean }): void => {
    connRef.current?.send({ t: 'session-update', id: s.id, patch })
    const apply = (x: SessionSummary): SessionSummary => ({
      ...x,
      ...(patch.title !== undefined ? { displayTitle: patch.title || x.title || x.id } : {}),
      ...(patch.pinned !== undefined ? { pinned: patch.pinned } : {}),
      ...(patch.favorite !== undefined ? { favorite: patch.favorite } : {})
    })
    setScan((cur) => (cur ? { ...cur, sessions: cur.sessions.map((x) => (x.id === s.id ? apply(x) : x)) } : cur))
    setSelected((cur) => (cur && cur.id === s.id ? apply(cur) : cur))
  }
  const sendText = (text: string, attachments?: Attachment[]): void => {
    const s = selectedRef.current
    if (!s) return
    const mode = settings.mode
    const model = modelId(settings.model)
    // A chat without an id is a NEW conversation: no file/sessionId yet — the
    // PC starts one in `cwd` and answers 'started' with its identity. A new
    // MANAGED chat also names its engine + per-conversation model.
    if (!s.id && s.connectorId === 'ollama') {
      pendingUserRef.current.push(text.trim())
      setMessages((m) => [...m, { role: 'user', text, timestamp: null, tools: [] }])
      connRef.current?.send({ t: 'send', connector: 'ollama', cwd: s.cwd, model: s.version, text })
      return
    }
    const ref = s.id ? { file: s.filePath, sessionId: s.id } : {}
    if (attachments && attachments.length > 0) {
      // No optimistic bubble: the composed user turn (caption + file paths) comes
      // back on the live tail.
      connRef.current?.send({ t: 'send', ...ref, cwd: s.cwd, text, attachments, mode, model })
      return
    }
    pendingUserRef.current.push(text.trim())
    setMessages((m) => [...m, { role: 'user', text, timestamp: null, tools: [] }])
    connRef.current?.send({ t: 'send', ...ref, cwd: s.cwd, text, mode, model })
  }
  const answerPerm = (allow: boolean): void => {
    if (perm) connRef.current?.send({ t: 'permission', id: perm.id, allow })
    setPerm(null)
  }
  const reconnect = (): void => {
    setState('connecting')
    setInfo(undefined)
    setScan(null)
    setAttempt((a) => a + 1)
  }

  // Connect to a brand-new target (fresh scan / manual URL). Saved on `hello`.
  const connectTarget = (tgt: Target, name?: string): void => {
    setDeviceName(name)
    setScan(null)
    setSelected(null)
    setSelectedProjectKey(null)
    setState('connecting')
    setInfo(undefined)
    setAttempt(0)
    setTarget(tgt)
  }
  const connectDevice = (d: SavedDevice): void => connectTarget(deviceToTarget(d), d.name)
  // Drop the live link and return to the device picker — WITHOUT forgetting it.
  const disconnect = (): void => {
    connRef.current?.close()
    setTarget(null)
    setScan(null)
    setSelected(null)
    setSelectedProjectKey(null)
    setState('connecting')
    setInfo(undefined)
    refreshDevices()
  }
  const forgetDevice = (id: string): void => {
    removeDevice(id)
    refreshDevices()
  }

  // One "navigate(-1)" step. Returns false at the root so the OS can leave the app.
  // Overlays (drawer, sheets, full-screen pages) close before any navigation.
  const goBack = (): boolean => {
    if (locked) return false // locked screen: back minimizes the app
    if (renameFor) {
      setRenameFor(null)
      return true
    }
    if (actionsFor) {
      setActionsFor(null)
      return true
    }
    if (shared) {
      setShared(null)
      void finishShareIntent()
      return true
    }
    if (drawerOpen) {
      setDrawerOpen(false)
      return true
    }
    if (newChat) {
      setNewChat(null)
      return true
    }
    if (showSettings) {
      setShowSettings(false)
      return true
    }
    if (showDevices) {
      setShowDevices(false)
      return true
    }
    if (perm) {
      setPerm(null)
      return true
    }
    if (selected) {
      closeChat()
      return true
    }
    if (selectedProjectKey) {
      setSelectedProjectKey(null)
      return true
    }
    if (target) {
      disconnect()
      return true
    }
    return false
  }
  const goBackRef = useRef(goBack)
  goBackRef.current = goBack

  // Android hardware back button → in-app navigate(-1); minimize at the root.
  useEffect(() => {
    if (!isNative()) return
    let cleanup = (): void => {}
    void (async () => {
      try {
        const { App: CapApp } = await import('@capacitor/app')
        const handle = await CapApp.addListener('backButton', () => {
          if (!goBackRef.current()) void CapApp.minimizeApp()
        })
        cleanup = (): void => void handle.remove()
      } catch {
        /* @capacitor/app absent (web build) — browser handles back */
      }
    })()
    return () => cleanup()
  }, [])

  // Auto-reconnect with backoff when the link drops (phone sleep, PC off…), but
  // NOT on a bad pairing key (handshake/decrypt) — that would loop forever.
  useEffect(() => {
    const retryable = state === 'closed' || (state === 'error' && info === 'socket')
    if (!target || !retryable) return
    const delay = Math.min(15000, 2000 * Math.pow(1.6, Math.min(attempt, 6)))
    const id = window.setTimeout(() => reconnect(), delay)
    return () => window.clearTimeout(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, info, target, attempt])

  // Native status bar polish (Android: dark, non-overlapping, amber-black).
  useEffect(() => {
    if (!isNative()) return
    void (async () => {
      try {
        const { StatusBar, Style } = await import('@capacitor/status-bar')
        await StatusBar.setOverlaysWebView({ overlay: false })
        await StatusBar.setStyle({ style: Style.Dark })
        await StatusBar.setBackgroundColor({ color: '#17130d' })
      } catch {
        /* iOS lacks setBackgroundColor, etc. — ignore */
      }
    })()
  }, [])

  // Android share target: content shared from another app lands here, then the
  // user routes it to a conversation (SharePickSheet).
  useEffect(() => onShareIntent((p) => setShared(p)), [])

  // Biometric lock: probe availability once (drives the Settings toggle), and
  // prompt right away when starting locked. If biometrics vanished since the
  // setting was enabled, fail OPEN — the lock is a convenience shield, the data
  // lives on the PC behind the paired E2E channel anyway.
  useEffect(() => {
    void biometricAvailable().then(setBioAvail)
    if (!lockedRef.current) return
    void (async () => {
      if (!(await biometricAvailable())) {
        setLocked(false)
        return
      }
      void tryUnlock()
    })()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Re-lock when the app leaves the foreground (ignoring the blur caused by the
  // biometric prompt itself), re-prompt when it comes back.
  useEffect(() => {
    if (!isNative()) return
    let cleanup = (): void => {}
    void (async () => {
      try {
        const { App: CapApp } = await import('@capacitor/app')
        const handle = await CapApp.addListener('appStateChange', ({ isActive }) => {
          if (promptingRef.current) return
          // The biometric dialog pauses/resumes the activity around itself:
          // ignore state flaps within 1.5 s of a prompt ending, otherwise its
          // dismissal both re-locks and re-prompts (seen as a double prompt).
          if (Date.now() - promptEndedAtRef.current < 1500) return
          if (!isActive && settingsRef.current.biometricLock) {
            lockedRef.current = true
            setLocked(true)
          } else if (isActive && lockedRef.current) {
            void tryUnlock()
          }
        })
        cleanup = (): void => void handle.remove()
      } catch {
        /* web build */
      }
    })()
    return () => cleanup()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  if (locked) {
    return <LockScreen onUnlock={() => void tryUnlock()} />
  }

  if (!target) {
    return (
      <div className="flex h-full flex-col">
        <Header online={false} onSettings={() => setShowSettings(true)} />
        <DeviceManager devices={devices} onConnect={connectDevice} onForget={forgetDevice} onTarget={connectTarget} />
        <SettingsPage
          open={showSettings}
          settings={settings}
          online={false}
          bioAvailable={bioAvail}
          onChange={changeSettings}
          onDevices={() => setShowSettings(false)}
          onClose={() => setShowSettings(false)}
        />
      </div>
    )
  }

  const groups = scan ? buildGroups(scan) : []
  const group = selectedProjectKey ? groups.find((g) => g.key === selectedProjectKey) ?? null : null

  const title = selected
    ? selected.displayTitle || selected.title || selected.id
    : group
      ? group.name
      : deviceName || t('app.title')

  // The FAB and the new-chat flow live on the browse screens (home + project),
  // never inside a chat or before the first scan.
  const browsing = !!scan && !selected

  return (
    <div className="flex h-full flex-col">
      <Header
        online={state === 'ready'}
        title={title}
        onBack={selected || group ? goBack : undefined}
        onMenu={!selected && !group ? () => setDrawerOpen(true) : undefined}
      />
      <Drawer
        open={drawerOpen}
        deviceName={deviceName}
        online={state === 'ready'}
        onClose={() => setDrawerOpen(false)}
        onHome={() => {
          setDrawerOpen(false)
          setShowDevices(false)
          setNewChat(null)
          if (selected) closeChat()
          setSelectedProjectKey(null)
        }}
        onSettings={() => {
          setDrawerOpen(false)
          setShowSettings(true)
        }}
        onDevices={() => {
          setDrawerOpen(false)
          setShowDevices(true)
        }}
      />
      {showDevices && (
        <div className="fixed inset-0 z-40 flex flex-col" style={{ background: 'hsl(var(--bg))' }}>
          <Header online={state === 'ready'} title={t('devices.title')} onBack={() => setShowDevices(false)} />
          <DeviceManager
            devices={devices}
            onConnect={(d) => {
              setShowDevices(false)
              connectDevice(d)
            }}
            onForget={forgetDevice}
            onTarget={(tgt) => {
              setShowDevices(false)
              connectTarget(tgt)
            }}
          />
        </div>
      )}
      <SettingsPage
        open={showSettings}
        settings={settings}
        deviceName={deviceName}
        host={hostOf(target.wsUrl)}
        online={state === 'ready'}
        bioAvailable={bioAvail}
        onChange={changeSettings}
        onDevices={() => {
          setShowSettings(false)
          setShowDevices(true)
        }}
        onClose={() => setShowSettings(false)}
      />
      {!scan ? (
        <StateBanner state={state} info={info} onRetry={reconnect} onUnpair={disconnect} />
      ) : selected ? (
        <Chat
          session={selected}
          messages={messages}
          activities={activities}
          interactive={interactive}
          busy={busy}
          perm={perm}
          control={control}
          mode={settings.mode}
          model={settings.model}
          onMode={(m) => changeSettings({ mode: m })}
          onModel={(m) => changeSettings({ model: m })}
          onSend={sendText}
          onPerm={answerPerm}
          prefill={prefill}
          limit={limit}
          onLimitContinue={continueOn}
          onLimitDismiss={() => setLimit(null)}
        />
      ) : group ? (
        <SessionList
          group={group}
          onOpen={openSession}
          onNew={(g) => g.path && setNewChat({ step: 'engine', group: g })}
          onActions={setActionsFor}
          liveIds={liveIds}
        />
      ) : (
        <Home
          scan={scan}
          onOpenSession={openSession}
          onOpenProject={setSelectedProjectKey}
          onActions={setActionsFor}
          onSearch={(q) => connRef.current?.send({ t: 'search', query: q })}
          hits={searchHits}
          liveIds={liveIds}
        />
      )}
      {/* Classic AI-app affordance: "+" bottom-right starts a conversation. */}
      {browsing && (
        <button
          aria-label={t('new.chat')}
          onClick={() => (group?.path ? setNewChat({ step: 'engine', group }) : setNewChat({ step: 'project' }))}
          className="fab"
        >
          ＋
        </button>
      )}
      <NewChatSheet
        state={newChat}
        groups={groups}
        interactive={interactive}
        models={ollamaModels}
        onStep={(s) => {
          if (s.step === 'model' && ollamaModels === null) connRef.current?.send({ t: 'ollama-models' })
          setNewChat(s)
        }}
        onClose={() => setNewChat(null)}
        onClaude={(g) => {
          setNewChat(null)
          openNewChat(g)
        }}
        onOllama={(g, model) => {
          setNewChat(null)
          openNewOllamaChat(g, model)
        }}
      />
      <ActionsSheet
        s={actionsFor}
        onClose={() => setActionsFor(null)}
        onRename={(s) => {
          setActionsFor(null)
          setRenameFor(s)
        }}
        onPin={(s) => {
          setActionsFor(null)
          updateSession(s, { pinned: !s.pinned })
        }}
        onFav={(s) => {
          setActionsFor(null)
          updateSession(s, { favorite: !s.favorite })
        }}
      />
      <RenameModal
        s={renameFor}
        onClose={() => setRenameFor(null)}
        onRename={(s, title) => {
          setRenameFor(null)
          updateSession(s, { title })
        }}
      />
      {shared && scan && !selected && (
        <SharePickSheet
          payload={shared}
          sessions={visibleSessions(scan)
            .filter((s) => drivableSession(s, interactive))
            // An attachment can only ride a Claude prompt (managed Ollama is text-only).
            .filter((s) => !shared.attachment || (s.connectorId ?? 'claude-code') === 'claude-code')
            .slice(0, 50)}
          groups={groups}
          onPick={(s) => {
            setPrefill(shared)
            setShared(null)
            shareFlowDone() // a later share (warm event) must fire again
            openSession(s)
          }}
          onNew={() => {
            setPrefill(shared)
            setShared(null)
            shareFlowDone()
            setNewChat({ step: 'project' })
          }}
          onClose={() => {
            setShared(null)
            void finishShareIntent()
          }}
        />
      )}
    </div>
  )
}

function Header({
  online,
  title,
  onBack,
  onMenu,
  onSettings
}: {
  online: boolean
  title?: string
  onBack?: () => void
  /** Root screens: hamburger opening the drawer (ChatGPT-style). */
  onMenu?: () => void
  onSettings?: () => void
}): JSX.Element {
  return (
    <header
      className="flex items-center gap-2 border-b px-3 py-3"
      style={{ borderColor: 'hsl(var(--border) / 0.5)', background: 'hsl(var(--panel))', paddingTop: 'max(12px, env(safe-area-inset-top))' }}
    >
      {/* ONE leading affordance per screen (standard nav): back arrow on
          sub-screens, hamburger on root screens — never both. */}
      {onBack && (
        <button onClick={onBack} aria-label={t('nav.back')} className="-ml-1 shrink-0 rounded px-1.5 text-2xl leading-none active:opacity-60" style={{ color: 'hsl(var(--primary))' }}>
          ‹
        </button>
      )}
      {!onBack && onMenu && (
        <button
          onClick={onMenu}
          aria-label={t('drawer.open')}
          className="-ml-1 shrink-0 rounded p-1.5 active:opacity-60"
          style={{ color: 'hsl(var(--primary))' }}
        >
          <MenuIcon />
        </button>
      )}
      <span className={`led shrink-0 ${online ? 'led-live' : ''}`} />
      <b className="phosphor min-w-0 truncate tracking-widest" style={{ color: 'hsl(var(--primary))' }}>
        {title ?? t('app.title')}
      </b>
      {onSettings && (
        <button
          onClick={onSettings}
          aria-label={t('settings.title')}
          title={t('settings.title')}
          className="ml-auto shrink-0 rounded p-1 active:opacity-60"
          style={{ color: 'hsl(var(--muted))' }}
        >
          <GearIcon />
        </button>
      )}
    </header>
  )
}

function StateBanner({
  state,
  info,
  onRetry,
  onUnpair
}: {
  state: ConnState
  info?: string
  onRetry: () => void
  onUnpair: () => void
}): JSX.Element {
  const isError = state === 'error' || state === 'closed'
  const label =
    state === 'error'
      ? t(`state.error.${info ?? 'socket'}`)
      : state === 'closed'
        ? t('state.closed')
        : state === 'ready'
          ? t('state.loading')
          : state === 'handshaking'
            ? t('state.handshaking')
            : t('state.connecting')
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-4 p-8 text-center">
      {!isError && <div className="spinner" />}
      <div style={{ color: isError ? 'hsl(var(--primary))' : 'hsl(var(--muted))' }}>{label}</div>
      {isError && (
        <div className="flex gap-2">
          <button
            onClick={onRetry}
            className="rounded-md px-4 py-2 text-sm font-medium"
            style={{ background: 'hsl(var(--primary))', color: 'hsl(34 45% 8%)' }}
          >
            {t('state.reconnect')}
          </button>
          <button
            onClick={onUnpair}
            className="rounded-md border px-4 py-2 text-sm"
            style={{ borderColor: 'hsl(var(--border))', color: 'hsl(var(--muted))' }}
          >
            {t('state.repair')}
          </button>
        </div>
      )}
    </div>
  )
}

function DeviceManager({
  devices,
  onConnect,
  onForget,
  onTarget
}: {
  devices: SavedDevice[]
  onConnect: (d: SavedDevice) => void
  onForget: (id: string) => void
  onTarget: (tgt: Target) => void
}): JSX.Element {
  const [url, setUrl] = useState('')
  const [err, setErr] = useState('')
  const [scanning, setScanning] = useState(false)

  const submit = (value: string): void => {
    const tgt = targetFromUrl(value.trim())
    if (tgt) onTarget(tgt)
    else setErr(t('pairing.invalid'))
  }
  const doScan = async (): Promise<void> => {
    setErr('')
    setScanning(true)
    try {
      const raw = await scanQr()
      if (raw) submit(raw)
      else setErr(t('pairing.scanfail'))
    } catch (e) {
      const m = e instanceof Error ? e.message : ''
      setErr(
        m === 'camera-denied'
          ? t('pairing.camdenied')
          : m === 'module-installing'
            ? t('pairing.installing')
            : t('pairing.scanfail')
      )
    } finally {
      setScanning(false)
    }
  }

  return (
    <div className="flex-1 overflow-y-auto">
      {devices.length > 0 && (
        <>
          <SectionLabel>{t('devices.title')}</SectionLabel>
          {devices.map((d) => (
            <div
              key={d.id}
              className="flex items-center gap-2 border-b px-4 py-3"
              style={{ borderColor: 'hsl(var(--border) / 0.3)' }}
            >
              <button onClick={() => onConnect(d)} className="min-w-0 flex-1 text-left active:opacity-70">
                <div className="truncate text-sm font-medium">{d.name}</div>
                <div className="mt-0.5 truncate text-[11px]" style={{ color: 'hsl(var(--muted))' }}>
                  {hostOf(d.wsUrl)} · {relTime(new Date(d.lastUsedAt).toISOString())}
                </div>
              </button>
              <button
                onClick={() => onConnect(d)}
                className="shrink-0 rounded-md px-3 py-1.5 text-xs font-medium"
                style={{ background: 'hsl(var(--primary))', color: 'hsl(34 45% 8%)' }}
              >
                {t('devices.connect')}
              </button>
              <button
                onClick={() => {
                  if (window.confirm(t('devices.removeConfirm'))) onForget(d.id)
                }}
                aria-label={t('devices.remove')}
                title={t('devices.remove')}
                className="shrink-0 rounded-md border px-2.5 py-1.5 text-sm leading-none"
                style={{ borderColor: 'hsl(var(--border))', color: 'hsl(var(--muted))' }}
              >
                ✕
              </button>
            </div>
          ))}
        </>
      )}

      <div className="flex flex-col items-center gap-5 p-8 text-center">
        <b className="phosphor text-lg tracking-widest" style={{ color: 'hsl(var(--primary))' }}>
          {devices.length > 0 ? t('devices.add') : 'COGPIT'}
        </b>
        {devices.length === 0 && <div className="text-base">{t('pairing.needed')}</div>}
        <p className="max-w-xs text-sm" style={{ color: 'hsl(var(--muted))' }}>
          {t('pairing.hint')}
        </p>
        {isNative() && (
          <button
            onClick={() => void doScan()}
            disabled={scanning}
            className="rounded-md px-6 py-3 text-sm font-medium"
            style={{ background: 'hsl(var(--primary))', color: 'hsl(34 45% 8%)', opacity: scanning ? 0.6 : 1 }}
          >
            {scanning ? t('pairing.scanning') : t('pairing.scan')}
          </button>
        )}
        <div className="flex w-full max-w-xs flex-col gap-2">
          <input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="http://192.168.x.x:8790/#c1..."
            className="rounded-md border bg-transparent px-3 py-2 text-xs"
            style={{ borderColor: 'hsl(var(--border))', color: 'hsl(var(--fg))' }}
          />
          <button
            onClick={() => submit(url)}
            className="rounded-md border px-3 py-2 text-sm"
            style={{ borderColor: 'hsl(var(--primary) / 0.5)', color: 'hsl(var(--primary))' }}
          >
            OK
          </button>
        </div>
        {err && (
          <div className="text-xs" style={{ color: 'hsl(var(--primary))' }}>
            {err}
          </div>
        )}
      </div>
    </div>
  )
}

function Home({
  scan,
  onOpenSession,
  onOpenProject,
  onActions,
  onSearch,
  hits,
  liveIds
}: {
  scan: ScanPayload
  onOpenSession: (s: SessionSummary) => void
  onOpenProject: (key: string) => void
  onActions?: (s: SessionSummary) => void
  /** Ask the PC for a full-text pass over its content index (debounced). */
  onSearch?: (q: string) => void
  hits: { query: string; ids: string[] } | null
  liveIds: Set<string>
}): JSX.Element {
  const [query, setQuery] = useState('')
  const groups = buildGroups(scan)
  const nameByKey = new Map(groups.map((g) => [g.key, g.name]))
  const all = visibleSessions(scan)
  const live = all.filter((s) => liveIds.has(s.id))
  const favs = all.filter((s) => s.pinned || s.favorite).slice(0, 15)
  const favIds = new Set(favs.map((s) => s.id))
  const recents = all.filter((s) => !favIds.has(s.id)).slice(0, 10)

  // Search replaces the sections with a flat result list: instant local matches
  // (title, project, first prompt) + the PC's full-text hits once they land.
  const needle = query.trim().toLowerCase()
  useEffect(() => {
    if (needle.length < 2 || !onSearch) return
    const id = window.setTimeout(() => onSearch(needle), 300)
    return () => window.clearTimeout(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needle])
  let results: { s: SessionSummary; content?: boolean }[] | null = null
  if (needle) {
    const local = all.filter((s) =>
      [s.displayTitle, s.title, s.projectName, nameByKey.get(s.projectKey), s.firstPrompt].some((v) =>
        (v ?? '').toLowerCase().includes(needle)
      )
    )
    const seen = new Set(local.map((s) => s.id))
    const remote =
      hits && hits.query === needle
        ? (() => {
            const idSet = new Set(hits.ids)
            return all.filter((s) => idSet.has(s.id) && !seen.has(s.id))
          })()
        : []
    results = [...local.map((s) => ({ s })), ...remote.map((s) => ({ s, content: true }))].slice(0, 50)
  }

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="px-3 pt-3">
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t('home.search')}
          inputMode="search"
          className="w-full rounded-xl border bg-transparent px-3 py-2 text-sm"
          style={{ borderColor: 'hsl(var(--border))', color: 'hsl(var(--fg))' }}
        />
      </div>
      {results !== null ? (
        <>
          <SectionLabel>{t('search.results')}</SectionLabel>
          {results.length === 0 && <Empty>{t('search.none')}</Empty>}
          {results.map(({ s, content }) => (
            <SessionRow
              key={s.id}
              s={s}
              live={liveIds.has(s.id)}
              projectLabel={nameByKey.get(s.projectKey) ?? s.projectName}
              chip={content ? t('search.inContent') : undefined}
              onOpen={onOpenSession}
              onActions={onActions}
            />
          ))}
        </>
      ) : (
        <>
          {live.length > 0 && (
            <>
              <SectionLabel>{t('live.title')}</SectionLabel>
              {live.map((s) => (
                <SessionRow key={s.id} s={s} live projectLabel={nameByKey.get(s.projectKey) ?? s.projectName} onOpen={onOpenSession} onActions={onActions} />
              ))}
            </>
          )}
          {favs.length > 0 && (
            <>
              <SectionLabel>{t('fav.title')}</SectionLabel>
              {favs.map((s) => (
                <SessionRow key={s.id} s={s} live={liveIds.has(s.id)} projectLabel={nameByKey.get(s.projectKey) ?? s.projectName} onOpen={onOpenSession} onActions={onActions} />
              ))}
            </>
          )}
          {recents.length > 0 && (
            <>
              <SectionLabel>{t('recent.title')}</SectionLabel>
              {recents.map((s) => (
                <SessionRow key={s.id} s={s} live={liveIds.has(s.id)} projectLabel={nameByKey.get(s.projectKey) ?? s.projectName} onOpen={onOpenSession} onActions={onActions} />
              ))}
            </>
          )}

          <SectionLabel>{t('projects.title')}</SectionLabel>
          {groups.length === 0 && <Empty>{t('projects.empty')}</Empty>}
          <ProjectTree groups={groups} onOpenProject={onOpenProject} />
        </>
      )}
    </div>
  )
}

/** Projects as a collapsible folder tree — same arrangement as the desktop
 *  sidebar (shared prefix stripped, sorted by name). See lib/projectTree.ts. */
function ProjectTree({
  groups,
  onOpenProject
}: {
  groups: Group[]
  onOpenProject: (key: string) => void
}): JSX.Element {
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const tree = buildProjectTree(
    groups.map((g) => ({
      key: g.key,
      name: g.name,
      path: g.path,
      count: g.sessions.length,
      lastActivity: g.lastActivity
    })),
    t('projects.others')
  )
  const toggle = (id: string): void =>
    setCollapsed((cur) => {
      const next = new Set(cur)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  return (
    <>
      {tree.map((node) => (
        <TreeRow key={node.id} node={node} depth={0} collapsed={collapsed} onToggle={toggle} onOpenProject={onOpenProject} />
      ))}
    </>
  )
}

function TreeRow({
  node,
  depth,
  collapsed,
  onToggle,
  onOpenProject
}: {
  node: ProjectTreeNode
  depth: number
  collapsed: Set<string>
  onToggle: (id: string) => void
  onOpenProject: (key: string) => void
}): JSX.Element {
  const hasChildren = node.children.length > 0
  const isOpen = !collapsed.has(node.id)
  const proj = node.project
  const n = node.count
  const onTap = (): void => {
    if (proj) onOpenProject(proj.key)
    else if (hasChildren) onToggle(node.id)
  }
  return (
    <>
      <div
        className="flex items-center border-b"
        style={{ borderColor: 'hsl(var(--border) / 0.3)', paddingLeft: depth * 14 + 8 }}
      >
        {hasChildren ? (
          <button
            onClick={() => onToggle(node.id)}
            aria-label={isOpen ? t('tree.collapse') : t('tree.expand')}
            className="flex h-10 w-7 shrink-0 items-center justify-center text-base active:opacity-70"
            style={{ color: 'hsl(var(--muted))' }}
          >
            <span style={{ display: 'inline-block', transition: 'transform .15s', transform: isOpen ? 'rotate(90deg)' : 'none' }}>
              ›
            </span>
          </button>
        ) : (
          <span className="w-7 shrink-0" />
        )}

        <button onClick={onTap} className="flex min-w-0 flex-1 items-center gap-2 py-2.5 pr-3 text-left active:opacity-70">
          <span className="min-w-0 flex-1">
            <span
              className="block truncate text-sm"
              style={{ color: proj ? 'hsl(var(--primary) / 0.95)' : 'hsl(var(--fg))', fontWeight: proj ? 600 : 500 }}
            >
              {node.name}
            </span>
            {proj && (
              <span className="mt-0.5 block truncate text-[11px]" style={{ color: 'hsl(var(--muted))' }}>
                {n} {n === 1 ? t('projects.convo') : t('projects.convos')} · {relTime(proj.lastActivity)}
              </span>
            )}
          </span>
          {proj ? (
            <span className="shrink-0 text-lg" style={{ color: 'hsl(var(--muted))' }}>
              ›
            </span>
          ) : (
            <span className="shrink-0 font-mono text-[11px] tabular-nums" style={{ color: 'hsl(var(--muted) / 0.7)' }}>
              {n}
            </span>
          )}
        </button>
      </div>

      {hasChildren &&
        isOpen &&
        node.children.map((c) => (
          <TreeRow key={c.id} node={c} depth={depth + 1} collapsed={collapsed} onToggle={onToggle} onOpenProject={onOpenProject} />
        ))}
    </>
  )
}

function SessionList({
  group,
  onOpen,
  onNew,
  onActions,
  liveIds
}: {
  group: Group
  onOpen: (s: SessionSummary) => void
  /** Start a NEW conversation in this project (absent = interaction off). */
  onNew?: (group: Group) => void
  onActions?: (s: SessionSummary) => void
  liveIds: Set<string>
}): JSX.Element {
  const n = group.sessions.length
  return (
    <div className="flex-1 overflow-y-auto">
      {onNew && group.path && (
        <div className="px-3 pt-3">
          <button
            onClick={() => onNew(group)}
            className="flex w-full items-center justify-center gap-2 rounded-xl border px-3 py-2.5 text-sm font-medium active:opacity-70"
            style={{ borderColor: 'hsl(var(--primary) / 0.5)', color: 'hsl(var(--primary))', background: 'hsl(var(--primary) / 0.08)' }}
          >
            <span aria-hidden>＋</span> {t('new.chat')}
          </button>
        </div>
      )}
      <SectionLabel>
        {n} {n === 1 ? t('projects.convo') : t('projects.convos')}
      </SectionLabel>
      {n === 0 && <Empty>{t('list.empty')}</Empty>}
      {group.sessions.map((s) => (
        <SessionRow key={s.id} s={s} live={liveIds.has(s.id)} onOpen={onOpen} onActions={onActions} />
      ))}
    </div>
  )
}

function SessionRow({
  s,
  projectLabel,
  live,
  chip,
  onOpen,
  onActions
}: {
  s: SessionSummary
  projectLabel?: string
  live?: boolean
  /** Extra context chip (e.g. "content" on a full-text search hit). */
  chip?: string
  onOpen: (s: SessionSummary) => void
  /** Long-press (Android) / right-click (web): rename, pin, favorite. */
  onActions?: (s: SessionSummary) => void
}): JSX.Element {
  return (
    <button
      onClick={() => onOpen(s)}
      onContextMenu={(e) => {
        if (onActions) {
          e.preventDefault()
          onActions(s)
        }
      }}
      className="flex w-full items-start gap-3 border-b px-4 py-3 text-left active:opacity-70"
      style={{ borderColor: 'hsl(var(--border) / 0.3)' }}
    >
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-1.5">
          {live && <span className="led led-live shrink-0" />}
          {s.pinned && <PinIcon />}
          {s.favorite && <StarIcon />}
          <div className="truncate text-sm font-medium">{s.displayTitle || s.title || s.id}</div>
          {/* Non-claude sessions carry their connector (claude = implicit default). */}
          {connectorShort(s.connectorId) && <span className="chip shrink-0">{connectorShort(s.connectorId)}</span>}
          {chip && <span className="chip shrink-0">{chip}</span>}
        </div>
        <div className="mt-0.5 truncate text-[11px]" style={{ color: 'hsl(var(--muted))' }}>
          {projectLabel ? (
            <span style={{ color: 'hsl(var(--primary) / 0.85)' }}>{projectLabel}</span>
          ) : (
            <>
              {s.messageCount} {t('list.msgs')}
              {s.gitBranch ? ` · ${s.gitBranch}` : ''}
            </>
          )}
          {' · '}
          {relTime(s.updatedAt)}
        </div>
      </div>
    </button>
  )
}

function PinIcon(): JSX.Element {
  return (
    <svg
      viewBox="0 0 24 24"
      width="12"
      height="12"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="shrink-0"
      style={{ color: 'hsl(var(--primary))' }}
    >
      <line x1="12" y1="17" x2="12" y2="22" />
      <path d="M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1v4.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24Z" />
    </svg>
  )
}

function PaperclipIcon(): JSX.Element {
  return (
    <svg
      viewBox="0 0 24 24"
      width="18"
      height="18"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48" />
    </svg>
  )
}

function PlusIcon(): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <line x1="12" y1="5" x2="12" y2="19" />
      <line x1="5" y1="12" x2="19" y2="12" />
    </svg>
  )
}

function CameraIcon(): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z" />
      <circle cx="12" cy="13" r="3" />
    </svg>
  )
}

function ImageIcon(): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
      <circle cx="8.5" cy="8.5" r="1.5" />
      <path d="m21 15-5-5L5 21" />
    </svg>
  )
}

function SendIcon(): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m22 2-7 20-4-9-9-4Z" />
      <path d="M22 2 11 13" />
    </svg>
  )
}

function StarIcon(): JSX.Element {
  return (
    <svg
      viewBox="0 0 24 24"
      width="12"
      height="12"
      fill="currentColor"
      aria-hidden="true"
      className="shrink-0"
      style={{ color: 'hsl(var(--primary))' }}
    >
      <path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77 5.82 21.02 7 14.14l-5-4.87 6.91-1.01L12 2z" />
    </svg>
  )
}

function GearIcon(): JSX.Element {
  return (
    <svg
      viewBox="0 0 24 24"
      width="20"
      height="20"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
    </svg>
  )
}

function OptionGroup({
  label,
  value,
  options,
  onPick
}: {
  label: string
  value: string
  options: { value: string; label: string }[]
  onPick: (v: string) => void
}): JSX.Element {
  return (
    <div className="mb-4">
      <div className="mb-1.5 text-xs uppercase tracking-widest" style={{ color: 'hsl(var(--muted))' }}>
        {label}
      </div>
      <div className="flex gap-2">
        {options.map((o) => {
          const on = o.value === value
          return (
            <button
              key={o.value}
              onClick={() => onPick(o.value)}
              className="flex-1 rounded-md border px-3 py-2 text-sm active:opacity-70"
              style={
                on
                  ? { borderColor: 'hsl(var(--primary))', background: 'hsl(var(--primary) / 0.12)', color: 'hsl(var(--primary))' }
                  : { borderColor: 'hsl(var(--border))', color: 'hsl(var(--fg))' }
              }
            >
              {o.label}
            </button>
          )
        })}
      </div>
    </div>
  )
}

/** Full-screen settings page: appearance, Claude defaults, notifications,
 *  connection info and app version. Opens from the drawer (and the pairing
 *  screen's gear), closes with its own back arrow or the hardware back. */
function SettingsPage({
  open,
  settings,
  deviceName,
  host,
  online,
  bioAvailable,
  onChange,
  onDevices,
  onClose
}: {
  open: boolean
  settings: MobileSettings
  deviceName?: string
  host?: string
  online: boolean
  /** Device supports biometrics (drives the lock toggle). */
  bioAvailable?: boolean
  onChange: (patch: Partial<MobileSettings>) => void
  onDevices: () => void
  onClose: () => void
}): JSX.Element | null {
  if (!open) return null
  return (
    <div className="fixed inset-0 z-50 flex flex-col" style={{ background: 'hsl(var(--bg))' }}>
      <Header online={online} title={t('settings.title')} onBack={onClose} />
      <div className="flex-1 overflow-y-auto" style={{ paddingBottom: 'max(24px, env(safe-area-inset-bottom))' }}>
        <SectionLabel>{t('settings.appearance')}</SectionLabel>
        <div className="px-4 pt-2">
          <OptionGroup
            label={t('settings.palette')}
            value={settings.palette}
            options={[
              { value: 'amber', label: t('palette.amber') },
              { value: 'pipboy', label: t('palette.pipboy') },
              { value: 'rose', label: t('palette.rose') }
            ]}
            onPick={(v) => onChange({ palette: v as Palette })}
          />
          <OptionGroup
            label={t('settings.scale')}
            value={settings.scale}
            options={[
              { value: 'sm', label: t('scale.sm') },
              { value: 'md', label: t('scale.md') },
              { value: 'lg', label: t('scale.lg') }
            ]}
            onPick={(v) => onChange({ scale: v as Scale })}
          />
          <OptionGroup
            label={t('settings.language')}
            value={settings.language}
            options={[
              { value: 'auto', label: t('lang.auto') },
              { value: 'fr', label: t('lang.fr') },
              { value: 'en', label: t('lang.en') }
            ]}
            onPick={(v) => onChange({ language: v as Language })}
          />
          <div className="-mt-2 mb-2 text-[11px]" style={{ color: 'hsl(var(--muted))' }}>
            {t('settings.langHint')}
          </div>
        </div>

        <SectionLabel>{t('settings.chatDefaults')}</SectionLabel>
        <div className="px-4 pt-2">
          <OptionGroup
            label={t('opt.mode')}
            value={settings.mode}
            options={[
              { value: 'auto', label: t('mode.auto') },
              { value: 'manual', label: t('mode.manual') }
            ]}
            onPick={(v) => onChange({ mode: v as ChatMode })}
          />
          <OptionGroup
            label={t('opt.model')}
            value={settings.model}
            options={[
              { value: 'default', label: t('model.default') },
              { value: 'opus', label: t('model.opus') },
              { value: 'sonnet', label: t('model.sonnet') },
              { value: 'haiku', label: t('model.haiku') }
            ]}
            onPick={(v) => onChange({ model: v as ModelChoice })}
          />
          <div className="-mt-2 mb-2 text-[11px]" style={{ color: 'hsl(var(--muted))' }}>
            {t('settings.chatDefaultsHint')}
          </div>
        </div>

        <SectionLabel>{t('settings.notifications')}</SectionLabel>
        <ToggleRow
          label={t('settings.notifyDone')}
          hint={t('settings.notifyDoneHint')}
          on={settings.notifyDone}
          onToggle={() => onChange({ notifyDone: !settings.notifyDone })}
        />

        <SectionLabel>{t('settings.security')}</SectionLabel>
        <ToggleRow
          label={t('settings.bioLock')}
          hint={bioAvailable ? t('settings.bioLockHint') : t('settings.bioUnavailable')}
          on={settings.biometricLock}
          disabled={!bioAvailable && !settings.biometricLock}
          onToggle={() => onChange({ biometricLock: !settings.biometricLock })}
        />

        <SectionLabel>{t('settings.connection')}</SectionLabel>
        <InfoRow label={t('settings.device')} value={deviceName ?? '—'} />
        <InfoRow label={t('settings.host')} value={host ?? '—'} />
        <InfoRow label={t('settings.status')} value={online ? t('drawer.connected') : t('drawer.offline')} />
        <div className="px-4 pt-3">
          <button
            onClick={onDevices}
            className="w-full rounded-xl border px-3 py-2.5 text-sm font-medium active:opacity-70"
            style={{ borderColor: 'hsl(var(--primary) / 0.5)', color: 'hsl(var(--primary))' }}
          >
            {t('devices.title')}
          </button>
        </div>

        <SectionLabel>{t('settings.about')}</SectionLabel>
        <InfoRow label={t('settings.version')} value={`Cogpit Mobile ${__APP_VERSION__}`} />
      </div>
    </div>
  )
}

/** A labelled switch row (notifications & co). State is never color-only: the
 *  thumb position plus an explicit On/Off caption carry it. */
function ToggleRow({
  label,
  hint,
  on,
  disabled,
  onToggle
}: {
  label: string
  hint?: string
  on: boolean
  disabled?: boolean
  onToggle: () => void
}): JSX.Element {
  return (
    <button
      role="switch"
      aria-checked={on}
      disabled={disabled}
      onClick={onToggle}
      className="flex w-full items-center gap-3 px-4 py-3 text-left active:opacity-70"
      style={disabled ? { opacity: 0.45 } : undefined}
    >
      <span className="min-w-0 flex-1">
        <span className="block text-sm" style={{ color: 'hsl(var(--fg))' }}>
          {label}
        </span>
        {hint && (
          <span className="mt-0.5 block text-[11px]" style={{ color: 'hsl(var(--muted))' }}>
            {hint}
          </span>
        )}
      </span>
      <span className="shrink-0 text-[11px]" style={{ color: on ? 'hsl(var(--primary))' : 'hsl(var(--muted))' }}>
        {on ? t('common.on') : t('common.off')}
      </span>
      <span
        aria-hidden
        className="relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border"
        style={
          on
            ? { background: 'hsl(var(--primary) / 0.9)', borderColor: 'hsl(var(--primary))' }
            : { background: 'hsl(var(--border) / 0.35)', borderColor: 'hsl(var(--border))' }
        }
      >
        <span
          className="inline-block h-4 w-4 rounded-full"
          style={{
            transition: 'transform .15s',
            transform: on ? 'translateX(24px)' : 'translateX(3px)',
            background: on ? 'hsl(34 45% 8%)' : 'hsl(var(--muted))'
          }}
        />
      </span>
    </button>
  )
}

/** A read-only label/value row (connection info, version…). */
function InfoRow({ label, value }: { label: string; value: string }): JSX.Element {
  return (
    <div className="flex items-center gap-3 border-b px-4 py-3" style={{ borderColor: 'hsl(var(--border) / 0.3)' }}>
      <span className="shrink-0 text-sm" style={{ color: 'hsl(var(--muted))' }}>
        {label}
      </span>
      <span className="min-w-0 flex-1 truncate text-right font-mono text-sm" style={{ color: 'hsl(var(--fg))' }}>
        {value}
      </span>
    </div>
  )
}

function SectionLabel({ children }: { children: ReactNode }): JSX.Element {
  return (
    <div className="px-4 pb-1 pt-3 text-xs uppercase tracking-widest" style={{ color: 'hsl(var(--muted))' }}>
      {children}
    </div>
  )
}

function Empty({ children }: { children: ReactNode }): JSX.Element {
  return (
    <div className="p-8 text-center text-sm" style={{ color: 'hsl(var(--muted))' }}>
      {children}
    </div>
  )
}

/** Coarse-pointer device (phone/tablet): gates the "take a photo" entry — on a
 *  desktop pointer an `<input capture>` would only open a file picker anyway. */
const IS_TOUCH =
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(pointer: coarse)').matches

function Chat({
  session,
  messages,
  activities,
  interactive,
  busy,
  perm,
  control,
  mode,
  model,
  onMode,
  onModel,
  onSend,
  onPerm,
  prefill,
  limit,
  onLimitContinue,
  onLimitDismiss
}: {
  session: SessionSummary
  messages: TranscriptMessage[]
  activities: TurnActivity[]
  interactive: boolean
  busy: boolean
  perm: PermReq | null
  control: 'mobile' | 'desktop' | null
  mode: ChatMode
  model: ModelChoice
  onMode: (m: ChatMode) => void
  onModel: (m: ModelChoice) => void
  onSend: (text: string, attachments?: Attachment[]) => void
  onPerm: (allow: boolean) => void
  /** Preload the composer (Android share target). Read once at mount. */
  prefill?: SharedPayload | null
  /** Failover proposal for a universal conversation (engine limit hit). */
  limit?: { engine: string; next: 'claude-code' | 'ollama' } | null
  onLimitContinue?: (next: 'claude-code' | 'ollama') => void
  onLimitDismiss?: () => void
}): JSX.Element {
  const connector = session.connectorId ?? 'claude-code'
  const drivable = drivableSession(session, interactive)
  const [draft, setDraft] = useState(() => prefill?.text ?? '')
  const [attachments, setAttachments] = useState<Attachment[]>(() => (prefill?.attachment ? [prefill.attachment] : []))
  const [attachErr, setAttachErr] = useState('')
  const [sending, setSending] = useState(false)
  const [listening, setListening] = useState(false)
  const [micErr, setMicErr] = useState('')
  const [plusOpen, setPlusOpen] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const fileRef = useRef<HTMLInputElement | null>(null)
  const cameraRef = useRef<HTMLInputElement | null>(null)
  const galleryRef = useRef<HTMLInputElement | null>(null)
  const endRef = useRef<HTMLDivElement | null>(null)
  const atBottomRef = useRef(true)
  // State twin of atBottomRef, only for showing the "jump to bottom" button.
  const [atBottom, setAtBottom] = useState(true)
  const dictationRef = useRef<Dictation | null>(null)
  const micBaseRef = useRef('')

  const stepCount = activities.reduce((n, a) => n + a.steps.length, 0)
  useEffect(() => {
    // Stick to the bottom only when the reader is already there — never yank
    // the view down under someone who scrolled up to read.
    if (atBottomRef.current) endRef.current?.scrollIntoView({ block: 'end' })
  }, [messages.length, busy, perm, stepCount, activities.length])

  // Tick a 1s clock while a turn is live, so the activity card's timer advances.
  const anyLive = activities.some((a) => a.endedAt == null)
  useEffect(() => {
    if (!anyLive) return
    setNow(Date.now())
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [anyLive])

  // Stop any in-flight dictation when the chat unmounts.
  useEffect(() => () => dictationRef.current?.stop(), [])

  // Clear the "sending" hint as soon as the PC starts responding or a turn lands.
  useEffect(() => {
    setSending(false)
  }, [busy, messages.length])
  useEffect(() => {
    if (!sending) return
    const id = window.setTimeout(() => setSending(false), 12000)
    return () => window.clearTimeout(id)
  }, [sending])

  const pick = (ref: { current: HTMLInputElement | null }): void => {
    setPlusOpen(false)
    setAttachErr('')
    ref.current?.click()
  }

  // Native: fire the real camera via the plugin — an <input capture> inside a
  // WebView tends to open the file picker instead. Browser: keep the input.
  const takePhoto = async (): Promise<void> => {
    setPlusOpen(false)
    setAttachErr('')
    if (!isNative()) {
      cameraRef.current?.click()
      return
    }
    const shot = await capturePhoto()
    if (!shot) return
    if (shot.dataB64.length * 0.75 > MAX_ATTACHMENT_BYTES) {
      setAttachErr(t('attach.toobig'))
      return
    }
    setAttachments((cur) => [...cur, shot])
  }
  const onFiles = async (e: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const files = Array.from(e.target.files ?? [])
    e.target.value = '' // let the same file be re-picked later
    const added: Attachment[] = []
    for (const f of files) {
      if (f.size > MAX_ATTACHMENT_BYTES) {
        setAttachErr(t('attach.toobig'))
        continue
      }
      try {
        added.push({ name: f.name, mime: f.type || 'application/octet-stream', dataB64: await readAsBase64(f) })
      } catch {
        setAttachErr(t('attach.readfail'))
      }
    }
    if (added.length) setAttachments((cur) => [...cur, ...added])
  }
  const removeAttachment = (i: number): void => setAttachments((cur) => cur.filter((_, j) => j !== i))

  const toggleMic = async (): Promise<void> => {
    if (listening) {
      dictationRef.current?.stop()
      return
    }
    setMicErr('')
    micBaseRef.current = draft
    setListening(true)
    try {
      dictationRef.current = await startDictation({
        lang: localeTag(),
        onPartial: (txt) => setDraft(joinDraft(micBaseRef.current, txt)),
        onFinal: (txt) => setDraft(joinDraft(micBaseRef.current, txt)),
        onEnd: () => {
          setListening(false)
          dictationRef.current = null
        },
        onError: (code) =>
          setMicErr(code === 'denied' ? t('mic.denied') : code === 'unsupported' ? t('mic.unsupported') : t('mic.error'))
      })
    } catch {
      setListening(false)
      setMicErr(t('mic.error'))
    }
  }

  const submit = (): void => {
    const text = draft.trim()
    if (!text && attachments.length === 0) return
    if (attachments.length > 0) {
      onSend(text, attachments)
      setSending(true)
    } else {
      onSend(text)
    }
    setDraft('')
    setAttachments([])
    setAttachErr('')
    // Sending re-engages follow mode: the user expects to see their message land.
    atBottomRef.current = true
    setAtBottom(true)
    requestAnimationFrame(() => endRef.current?.scrollIntoView({ block: 'end' }))
  }

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-3"
          onScroll={(e) => {
            const el = e.currentTarget
            const near = el.scrollHeight - el.scrollTop - el.clientHeight < 80
            atBottomRef.current = near
            if (near !== atBottom) setAtBottom(near)
          }}
        >
          <Timeline messages={messages} activities={activities} now={now} engineName={engineNameFor(session)} />
          {perm && (
            <div className="self-start rounded-xl border p-3 text-sm" style={{ borderColor: 'hsl(var(--primary) / 0.5)', background: 'hsl(var(--panel))' }}>
              <div className="mb-1.5">{perm.title || t('perm.title')}</div>
              <div className="mb-2 flex flex-wrap items-center gap-1.5">
                <span className="chip">⚙ {perm.tool}</span>
                {perm.detail && (
                  <span className="truncate text-[11px]" style={{ color: 'hsl(var(--muted))' }}>
                    {perm.detail}
                  </span>
                )}
              </div>
              <div className="flex gap-2">
                <button onClick={() => onPerm(true)} className="flex-1 rounded-md px-3 py-1.5 font-medium" style={{ background: 'hsl(var(--primary))', color: 'hsl(34 45% 8%)' }}>
                  {t('perm.allow')}
                </button>
                <button onClick={() => onPerm(false)} className="flex-1 rounded-md border px-3 py-1.5" style={{ borderColor: 'hsl(var(--border))' }}>
                  {t('perm.deny')}
                </button>
              </div>
            </div>
          )}
          <div ref={endRef} />
        </div>
        {/* Catch-up: appears once the reader scrolls away from the live tail. */}
        {!atBottom && (
          <button
            onClick={() => {
              atBottomRef.current = true
              setAtBottom(true)
              endRef.current?.scrollIntoView({ block: 'end' })
            }}
            aria-label={t('chat.scrollDown')}
            title={t('chat.scrollDown')}
            className="absolute bottom-3 right-3 z-10 flex h-9 w-9 items-center justify-center rounded-full border active:opacity-60"
            style={{ background: 'hsl(var(--panel))', borderColor: 'hsl(var(--border))', color: 'hsl(var(--primary))' }}
          >
            <ArrowDownIcon />
          </button>
        )}
      </div>

      {limit && (
        <div
          className="flex items-center gap-2 border-t px-3 py-2"
          style={{ borderColor: 'hsl(var(--primary) / 0.4)', background: 'hsl(var(--primary) / 0.1)' }}
        >
          <span className="min-w-0 flex-1 truncate text-[12px]" style={{ color: 'hsl(var(--fg))' }}>
            {t('limit.banner', { engine: limit.engine === 'claude-code' ? 'Claude' : 'Ollama' })}
          </span>
          <button
            onClick={() => onLimitContinue?.(limit.next)}
            className="shrink-0 rounded-md px-2.5 py-1.5 text-xs font-medium active:opacity-70"
            style={{ background: 'hsl(var(--primary))', color: 'hsl(34 45% 8%)' }}
          >
            {t('limit.continue', { name: limit.next === 'claude-code' ? 'Claude' : 'Ollama' })}
          </button>
          <button
            onClick={() => onLimitDismiss?.()}
            aria-label={t('drawer.close')}
            className="shrink-0 px-1 text-sm active:opacity-70"
            style={{ color: 'hsl(var(--muted))' }}
          >
            ✕
          </button>
        </div>
      )}
      {control === 'desktop' && (
        <div
          className="border-t px-3 py-1.5 text-center text-[11px]"
          style={{ borderColor: 'hsl(var(--primary) / 0.4)', background: 'hsl(var(--primary) / 0.1)', color: 'hsl(var(--primary))' }}
        >
          {t('control.onPC')}
        </div>
      )}
      {control === 'mobile' && (
        <div
          className="border-t px-3 py-1 text-center text-[10px]"
          style={{ borderColor: 'hsl(var(--border) / 0.5)', color: 'hsl(var(--muted))' }}
        >
          {t('control.onMobile')}
        </div>
      )}

      {drivable ? (
        <div
          className="border-t"
          style={{ borderColor: 'hsl(var(--border) / 0.5)', background: 'hsl(var(--panel))', paddingBottom: 'max(8px, env(safe-area-inset-bottom))' }}
        >
          {/* Mode & model pickers are Claude-specific; a managed Ollama chat is
              bound to its own model and has no permission modes. */}
          {connector === 'claude-code' && (
            <div className="flex items-center gap-2 px-2 pt-2">
              <ModeToggle mode={mode} onMode={onMode} />
              <ModelSelect model={model} onModel={onModel} />
              {micErr && (
                <span className="ml-auto truncate text-[10px]" style={{ color: 'hsl(var(--primary))' }}>
                  {micErr}
                </span>
              )}
            </div>
          )}
          {attachments.length > 0 && (
            <div className="flex flex-wrap gap-1.5 px-2 pt-2">
              {attachments.map((a, i) => (
                <span key={i} className="chip" style={{ gap: 5 }}>
                  <span>{a.mime.startsWith('image/') ? '🖼' : '📄'}</span>
                  <span className="max-w-[120px] truncate">{a.name}</span>
                  <button onClick={() => removeAttachment(i)} aria-label={t('attach.remove')} style={{ marginLeft: 2, opacity: 0.8 }}>
                    ✕
                  </button>
                </span>
              ))}
            </div>
          )}
          {(sending || attachErr || listening) && (
            <div className="px-3 pt-1.5 text-[11px]" style={{ color: attachErr ? 'hsl(var(--primary))' : 'hsl(var(--muted))' }}>
              {attachErr || (listening ? t('mic.listening') : t('attach.sending'))}
            </div>
          )}
          <div className="flex items-end gap-2 p-2">
            <input ref={fileRef} type="file" multiple className="hidden" onChange={(e) => void onFiles(e)} />
            <input ref={cameraRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => void onFiles(e)} />
            <input ref={galleryRef} type="file" accept="image/*" multiple className="hidden" onChange={(e) => void onFiles(e)} />
            {/* Attachments ride the Claude prompt (file paths) — the managed
                Ollama engine is text-only, so the "+" menu hides there. */}
            {connector === 'claude-code' && (
              <div className="relative shrink-0">
                {plusOpen && <div className="fixed inset-0 z-10" onClick={() => setPlusOpen(false)} />}
                <button
                  onClick={() => setPlusOpen((o) => !o)}
                  aria-label={t('attach.add')}
                  title={t('attach.add')}
                  aria-expanded={plusOpen}
                  className="flex h-10 w-10 items-center justify-center rounded-full border active:opacity-60"
                  style={{ borderColor: 'hsl(var(--border))', color: 'hsl(var(--primary))' }}
                >
                  <PlusIcon />
                </button>
                {plusOpen && (
                  <div
                    className="absolute bottom-12 left-0 z-20 min-w-[210px] overflow-hidden rounded-xl border py-1"
                    style={{ borderColor: 'hsl(var(--border))', background: 'hsl(var(--panel))' }}
                  >
                    <AttachOption icon={<PaperclipIcon />} label={t('attach.file')} onClick={() => pick(fileRef)} />
                    {IS_TOUCH && <AttachOption icon={<CameraIcon />} label={t('attach.camera')} onClick={() => void takePhoto()} />}
                    <AttachOption icon={<ImageIcon />} label={t('attach.gallery')} onClick={() => pick(galleryRef)} />
                  </div>
                )}
              </div>
            )}
            {voiceSupported() && (
              <button
                onClick={() => void toggleMic()}
                aria-label={listening ? t('mic.stop') : t('mic.start')}
                title={listening ? t('mic.stop') : t('mic.start')}
                className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full border active:opacity-60 ${listening ? 'animate-pulse' : ''}`}
                style={
                  listening
                    ? { borderColor: 'hsl(var(--primary))', background: 'hsl(var(--primary) / 0.18)', color: 'hsl(var(--primary))' }
                    : { borderColor: 'hsl(var(--border))', color: 'hsl(var(--primary))' }
                }
              >
                <MicIcon />
              </button>
            )}
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                // Enter inserts a newline (mobile keyboards); Ctrl/Cmd+Enter
                // sends, for hardware keyboards. The send button does the rest.
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault()
                  submit()
                }
              }}
              rows={1}
              placeholder={t('chat.placeholder')}
              className="max-h-28 min-h-[40px] flex-1 resize-none rounded-2xl border bg-transparent px-3 py-2 text-sm"
              style={{ borderColor: 'hsl(var(--border))', color: 'hsl(var(--fg))' }}
            />
            <button
              onClick={submit}
              aria-label={t('chat.send')}
              title={t('chat.send')}
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full active:opacity-60"
              style={{ background: 'hsl(var(--primary))', color: 'hsl(34 45% 8%)' }}
            >
              <SendIcon />
            </button>
          </div>
        </div>
      ) : (
        <div className="border-t p-2 text-center text-[11px]" style={{ borderColor: 'hsl(var(--border) / 0.5)', color: 'hsl(var(--muted))' }}>
          {connector === 'claude-code' ? t('chat.readonly') : t('chat.viewOnly')}
        </div>
      )}
    </div>
  )
}

/** One row of the "+" attachment menu. */
function AttachOption({ icon, label, onClick }: { icon: ReactNode; label: string; onClick: () => void }): JSX.Element {
  return (
    <button
      onClick={onClick}
      className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left text-sm active:opacity-60"
      style={{ color: 'hsl(var(--fg))' }}
    >
      <span style={{ color: 'hsl(var(--primary))' }}>{icon}</span>
      {label}
    </button>
  )
}

/** New-conversation flow state: pick a project, then the engine, then (ollama)
 *  the model. `group` is set from the engine step onwards. */
interface NewChatState {
  step: 'project' | 'engine' | 'model'
  group?: Group
}

/** ChatGPT-style slide-in drawer: navigation + paired devices, settings pinned
 *  at the bottom. Switching PCs lives in "Paired devices" (no duplicate entry). */
function Drawer({
  open,
  deviceName,
  online,
  onClose,
  onHome,
  onSettings,
  onDevices
}: {
  open: boolean
  deviceName?: string
  online: boolean
  onClose: () => void
  onHome: () => void
  onSettings: () => void
  onDevices: () => void
}): JSX.Element | null {
  if (!open) return null
  return (
    <div className="fixed inset-0 z-40">
      <div className="absolute inset-0" style={{ background: 'rgb(0 0 0 / 0.55)' }} onClick={onClose} />
      <div
        className="absolute bottom-0 left-0 top-0 flex w-72 max-w-[85vw] flex-col border-r"
        style={{
          background: 'hsl(var(--panel))',
          borderColor: 'hsl(var(--border) / 0.5)',
          paddingTop: 'max(12px, env(safe-area-inset-top))',
          paddingBottom: 'max(12px, env(safe-area-inset-bottom))'
        }}
      >
        <div className="flex items-center gap-2 px-4 pb-3">
          <span className={`led shrink-0 ${online ? 'led-live' : ''}`} />
          <b className="phosphor min-w-0 flex-1 truncate tracking-widest" style={{ color: 'hsl(var(--primary))' }}>
            {t('app.title')}
          </b>
          <button onClick={onClose} aria-label={t('drawer.close')} className="rounded px-2 text-xl active:opacity-60" style={{ color: 'hsl(var(--muted))' }}>
            ✕
          </button>
        </div>
        <div className="px-4 pb-3 text-[11px]" style={{ color: 'hsl(var(--muted))' }}>
          {deviceName ?? '—'} · {online ? t('drawer.connected') : t('drawer.offline')}
        </div>
        <div className="border-t" style={{ borderColor: 'hsl(var(--border) / 0.4)' }} />
        <DrawerItem icon={<ChatsIcon />} label={t('drawer.conversations')} onClick={onHome} />
        <DrawerItem icon={<PhoneIcon />} label={t('devices.title')} onClick={onDevices} />
        <div className="flex-1" />
        <div className="border-t" style={{ borderColor: 'hsl(var(--border) / 0.4)' }} />
        <DrawerItem icon={<GearIcon />} label={t('settings.title')} onClick={onSettings} />
      </div>
    </div>
  )
}

function DrawerItem({ icon, label, onClick }: { icon: ReactNode; label: string; onClick: () => void }): JSX.Element {
  return (
    <button
      onClick={onClick}
      className="flex w-full items-center gap-3 px-4 py-3.5 text-left text-sm active:opacity-70"
      style={{ color: 'hsl(var(--fg))' }}
    >
      <span className="shrink-0" style={{ color: 'hsl(var(--primary))' }}>
        {icon}
      </span>
      {label}
    </button>
  )
}

/** Bottom sheet of the new-conversation flow: project → engine → model. */
function NewChatSheet({
  state,
  groups,
  interactive,
  models,
  onStep,
  onClose,
  onClaude,
  onOllama
}: {
  state: NewChatState | null
  groups: Group[]
  interactive: boolean
  models: OllamaModelDetail[] | null
  onStep: (s: NewChatState) => void
  onClose: () => void
  onClaude: (g: Group) => void
  onOllama: (g: Group, model: string) => void
}): JSX.Element | null {
  const [filter, setFilter] = useState('')
  if (!state) return null
  const withPath = groups.filter((g) => g.path)
  const needle = filter.trim().toLowerCase()
  const list = needle ? withPath.filter((g) => g.name.toLowerCase().includes(needle) || (g.path ?? '').toLowerCase().includes(needle)) : withPath
  const title = state.step === 'project' ? t('new.pickProject') : state.step === 'engine' ? t('new.pickEngine') : t('new.pickModel')
  return (
    <div className="fixed inset-0 z-40 flex flex-col justify-end">
      <div className="absolute inset-0" style={{ background: 'rgb(0 0 0 / 0.55)' }} onClick={onClose} />
      <div
        className="relative max-h-[75vh] overflow-y-auto rounded-t-2xl border-t p-4"
        style={{
          background: 'hsl(var(--panel))',
          borderColor: 'hsl(var(--border) / 0.5)',
          paddingBottom: 'max(16px, env(safe-area-inset-bottom))'
        }}
      >
        <div className="mb-3 flex items-center justify-between">
          <b className="phosphor tracking-widest" style={{ color: 'hsl(var(--primary))' }}>
            {title}
          </b>
          <button onClick={onClose} aria-label={t('drawer.close')} className="rounded px-2 text-xl active:opacity-60" style={{ color: 'hsl(var(--muted))' }}>
            ✕
          </button>
        </div>
        {state.step === 'project' && (
          <>
            <input
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder={t('new.filterPlaceholder')}
              className="mb-2 w-full rounded-xl border bg-transparent px-3 py-2 text-sm"
              style={{ borderColor: 'hsl(var(--border))', color: 'hsl(var(--fg))' }}
            />
            {list.map((g) => (
              <SheetRow key={g.key} label={g.name} detail={g.path ?? undefined} onClick={() => onStep({ step: 'engine', group: g })} />
            ))}
            {list.length === 0 && <Empty>{t('projects.empty')}</Empty>}
          </>
        )}
        {state.step === 'engine' && state.group && (
          <>
            {interactive && <SheetRow label="Claude Code" detail={t('new.engineClaudeHint')} onClick={() => onClaude(state.group as Group)} />}
            <SheetRow label="Ollama" detail={t('new.engineOllamaHint')} onClick={() => onStep({ step: 'model', group: state.group })} />
          </>
        )}
        {state.step === 'model' && state.group && (
          <>
            {models === null && <Empty>{t('new.modelsLoading')}</Empty>}
            {models?.map((m) => (
              <SheetRow key={m.name} label={m.name} detail={ollamaHintFor(m)} onClick={() => onOllama(state.group as Group, m.name)} />
            ))}
            {models !== null && models.length === 0 && <Empty>{t('new.noModels')}</Empty>}
          </>
        )}
      </div>
    </div>
  )
}

/** Bottom sheet opened by a long-press on a session row. */
function ActionsSheet({
  s,
  onClose,
  onRename,
  onPin,
  onFav
}: {
  s: SessionSummary | null
  onClose: () => void
  onRename: (s: SessionSummary) => void
  onPin: (s: SessionSummary) => void
  onFav: (s: SessionSummary) => void
}): JSX.Element | null {
  if (!s) return null
  return (
    <div className="fixed inset-0 z-50 flex flex-col justify-end">
      <div className="absolute inset-0" style={{ background: 'rgb(0 0 0 / 0.55)' }} onClick={onClose} />
      <div
        className="relative rounded-t-2xl border-t py-2"
        style={{
          background: 'hsl(var(--panel))',
          borderColor: 'hsl(var(--border) / 0.5)',
          paddingBottom: 'max(12px, env(safe-area-inset-bottom))'
        }}
      >
        <div className="truncate px-4 pb-1 pt-2 text-sm font-medium" style={{ color: 'hsl(var(--primary))' }}>
          {s.displayTitle || s.title || s.id}
        </div>
        <DrawerItem icon={<PencilIcon />} label={t('actions.rename')} onClick={() => onRename(s)} />
        <DrawerItem icon={<PinIcon />} label={s.pinned ? t('actions.unpin') : t('actions.pin')} onClick={() => onPin(s)} />
        <DrawerItem icon={<StarIcon />} label={s.favorite ? t('actions.unfav') : t('actions.fav')} onClick={() => onFav(s)} />
      </div>
    </div>
  )
}

/** Rename dialog (Electron-style RenameModal, phone-sized). */
function RenameModal({
  s,
  onClose,
  onRename
}: {
  s: SessionSummary | null
  onClose: () => void
  onRename: (s: SessionSummary, title: string) => void
}): JSX.Element | null {
  const [value, setValue] = useState('')
  useEffect(() => {
    setValue(s ? s.displayTitle || s.title || '' : '')
  }, [s])
  if (!s) return null
  const submit = (): void => onRename(s, value.trim())
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-6" style={{ background: 'rgb(0 0 0 / 0.55)' }} onClick={onClose}>
      <div
        className="w-full max-w-sm rounded-2xl border p-4"
        style={{ background: 'hsl(var(--panel))', borderColor: 'hsl(var(--border))' }}
        onClick={(e) => e.stopPropagation()}
      >
        <b className="phosphor mb-3 block tracking-widest" style={{ color: 'hsl(var(--primary))' }}>
          {t('rename.title')}
        </b>
        <input
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              submit()
            }
          }}
          autoFocus
          className="mb-3 w-full rounded-xl border bg-transparent px-3 py-2 text-sm"
          style={{ borderColor: 'hsl(var(--border))', color: 'hsl(var(--fg))' }}
        />
        <div className="flex gap-2">
          <button onClick={onClose} className="flex-1 rounded-md border px-3 py-2 text-sm" style={{ borderColor: 'hsl(var(--border))', color: 'hsl(var(--muted))' }}>
            {t('rename.cancel')}
          </button>
          <button onClick={submit} className="flex-1 rounded-md px-3 py-2 text-sm font-medium" style={{ background: 'hsl(var(--primary))', color: 'hsl(34 45% 8%)' }}>
            {t('rename.ok')}
          </button>
        </div>
      </div>
    </div>
  )
}

/** Share-target router: pick the conversation that receives the shared content. */
function SharePickSheet({
  payload,
  sessions,
  groups,
  onPick,
  onNew,
  onClose
}: {
  payload: SharedPayload
  sessions: SessionSummary[]
  groups: Group[]
  onPick: (s: SessionSummary) => void
  onNew: () => void
  onClose: () => void
}): JSX.Element {
  const nameByKey = new Map(groups.map((g) => [g.key, g.name]))
  const preview = payload.text ? payload.text : `🖼 ${payload.attachment?.name ?? t('share.attachment')}`
  return (
    <div className="fixed inset-0 z-50 flex flex-col" style={{ background: 'hsl(var(--bg))' }}>
      <Header online title={t('share.title')} onBack={onClose} />
      <div
        className="mx-3 mt-3 truncate rounded-xl border px-3 py-2 text-xs"
        style={{ borderColor: 'hsl(var(--primary) / 0.4)', background: 'hsl(var(--primary) / 0.08)', color: 'hsl(var(--fg))' }}
      >
        {preview}
      </div>
      <div className="px-4 pt-2 text-[11px]" style={{ color: 'hsl(var(--muted))' }}>
        {t('share.hint')}
      </div>
      <div className="flex-1 overflow-y-auto">
        <div className="px-3 pt-3">
          <button
            onClick={onNew}
            className="flex w-full items-center justify-center gap-2 rounded-xl border px-3 py-2.5 text-sm font-medium active:opacity-70"
            style={{ borderColor: 'hsl(var(--primary) / 0.5)', color: 'hsl(var(--primary))', background: 'hsl(var(--primary) / 0.08)' }}
          >
            <span aria-hidden>＋</span> {t('new.chat')}
          </button>
        </div>
        <SectionLabel>{t('recent.title')}</SectionLabel>
        {sessions.length === 0 && <Empty>{t('list.empty')}</Empty>}
        {sessions.map((s) => (
          <SessionRow key={s.id} s={s} projectLabel={nameByKey.get(s.projectKey) ?? s.projectName} onOpen={onPick} />
        ))}
      </div>
    </div>
  )
}

/** Opt-in biometric gate, shown instead of the whole app while locked. */
function LockScreen({ onUnlock }: { onUnlock: () => void }): JSX.Element {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-5 p-8 text-center">
      <b className="phosphor text-lg tracking-widest" style={{ color: 'hsl(var(--primary))' }}>
        COGPIT
      </b>
      <LockIcon />
      <div className="text-sm" style={{ color: 'hsl(var(--muted))' }}>
        {t('lock.title')}
      </div>
      <button
        onClick={onUnlock}
        className="rounded-md px-6 py-3 text-sm font-medium"
        style={{ background: 'hsl(var(--primary))', color: 'hsl(34 45% 8%)' }}
      >
        {t('lock.unlock')}
      </button>
    </div>
  )
}

function SheetRow({ label, detail, onClick }: { label: string; detail?: string; onClick: () => void }): JSX.Element {
  return (
    <button
      onClick={onClick}
      className="mb-1 flex w-full flex-col rounded-xl border px-3 py-2.5 text-left active:opacity-70"
      style={{ borderColor: 'hsl(var(--border) / 0.7)' }}
    >
      <span className="truncate text-sm font-medium" style={{ color: 'hsl(var(--fg))' }}>
        {label}
      </span>
      {detail && (
        <span className="truncate font-mono text-[10px]" style={{ color: 'hsl(var(--muted))' }}>
          {detail}
        </span>
      )}
    </button>
  )
}

function MenuIcon(): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <line x1="4" y1="7" x2="20" y2="7" />
      <line x1="4" y1="12" x2="16" y2="12" />
      <line x1="4" y1="17" x2="20" y2="17" />
    </svg>
  )
}

function PhoneIcon(): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="7" y="2" width="10" height="20" rx="2" />
      <line x1="11" y1="18" x2="13" y2="18" />
    </svg>
  )
}

function PencilIcon(): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />
    </svg>
  )
}

function LockIcon(): JSX.Element {
  return (
    <svg
      viewBox="0 0 24 24"
      width="36"
      height="36"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      style={{ color: 'hsl(var(--primary))' }}
    >
      <rect width="18" height="11" x="3" y="11" rx="2" ry="2" />
      <path d="M7 11V7a5 5 0 0 1 10 0v4" />
    </svg>
  )
}

function ChatsIcon(): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
    </svg>
  )
}

function ArrowDownIcon(): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <line x1="12" y1="5" x2="12" y2="19" />
      <polyline points="19 12 12 19 5 12" />
    </svg>
  )
}

/** Short badge for non-claude connectors (claude rows stay unadorned). */
function connectorShort(id: string | undefined): string | null {
  switch (id) {
    case 'gemini-cli':
      return 'gemini'
    case 'codex-cli':
      return 'codex'
    case 'ollama':
      return 'ollama'
    case 'cogpit-chat':
      return 'multi'
    default:
      return null
  }
}

/** Append dictated text onto whatever was typed before dictation started. */
function joinDraft(base: string, add: string): string {
  const b = base.trim()
  return b ? `${b} ${add}` : add
}

function fmtElapsed(s: number): string {
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  return `${m}m${(s % 60).toString().padStart(2, '0')}s`
}

function stepText(s: ActivityStep): string {
  return s.kind === 'thinking' ? t('activity.thinking') : s.label
}

/** The chat body: real messages interleaved with each turn's activity card,
 *  anchored so a turn's activity sits between its question and its answer. */
function Timeline({
  messages,
  activities,
  now,
  engineName
}: {
  messages: TranscriptMessage[]
  activities: TurnActivity[]
  now: number
  /** Who answers here — "Claude", "Gemini", an Ollama model name… */
  engineName: string
}): JSX.Element {
  // Machine turns are EMPTIED (not filtered out) so indexes keep matching the
  // activity anchors; empty bubbles are skipped by the render loop below.
  const cleaned = messages.map((m) => (isMachineMessage(m) ? { ...m, text: '' } : { ...m, text: cleanText(m.text) }))
  const byAnchor = new Map<number, TurnActivity[]>()
  for (const a of activities) {
    const arr = byAnchor.get(a.anchor)
    if (arr) arr.push(a)
    else byAnchor.set(a.anchor, [a])
  }
  const items: ReactNode[] = []
  for (let i = 0; i <= cleaned.length; i++) {
    for (const a of byAnchor.get(i) ?? []) {
      // A finished turn that did no tool work (plain text answer) needs no card.
      if (a.endedAt != null && a.steps.length === 0) continue
      items.push(<ActivityCard key={`a${a.id}`} act={a} now={now} engineName={engineName} />)
    }
    if (i < cleaned.length) {
      const m = cleaned[i]
      // Tool-only steps (no prose) are represented by the activity card now, so
      // keep the chat to question → activity → answer instead of a chip per call.
      if (m.text.trim() !== '') items.push(<Bubble key={`m${i}`} m={m} assistantLabel={engineName} />)
    }
  }
  return <>{items}</>
}

/** Live/collapsed card for one turn's activity: a running clock, the last action,
 *  and an expandable full history of what Claude did. */
function ActivityCard({ act, now, engineName }: { act: TurnActivity; now: number; engineName: string }): JSX.Element {
  const [open, setOpen] = useState(false)
  const live = act.endedAt == null
  const elapsed = Math.max(0, Math.floor(((live ? now : (act.endedAt as number)) - act.startedAt) / 1000))
  const last = act.steps[act.steps.length - 1]
  const n = act.steps.length
  return (
    <div
      className="w-full max-w-[92%] self-start rounded-xl border p-2.5 text-sm"
      style={{ borderColor: 'hsl(var(--primary) / 0.35)', background: 'hsl(var(--panel))' }}
    >
      <div className="flex items-center gap-2">
        {live ? <span className="spinner-sm shrink-0" /> : <span className="shrink-0" style={{ color: 'hsl(var(--primary))' }}>✓</span>}
        <span className="min-w-0 flex-1 truncate tracking-wide" style={{ color: 'hsl(var(--primary))' }}>
          {t('activity.working', { name: engineName })}
        </span>
        <span className="shrink-0 font-mono text-[11px] tabular-nums" style={{ color: 'hsl(var(--muted))' }}>
          {fmtElapsed(elapsed)}
        </span>
      </div>
      {live && (
        <div className="mt-1 truncate text-[12px]" style={{ color: 'hsl(var(--muted))' }}>
          {last ? stepText(last) : t('activity.starting')}
        </div>
      )}
      {n > 0 && (
        <button
          onClick={() => setOpen((o) => !o)}
          className="mt-1.5 text-[11px] underline active:opacity-70"
          style={{ color: 'hsl(var(--muted))' }}
        >
          {n} {n === 1 ? t('activity.action') : t('activity.actions')} · {open ? t('activity.hide') : t('activity.show')}
        </button>
      )}
      {open && (
        <ol className="mt-1.5 flex flex-col gap-1">
          {act.steps.map((s, i) => (
            <li key={i} className="flex items-start gap-1.5 text-[12px]">
              <span className="shrink-0" style={{ color: 'hsl(var(--primary) / 0.7)' }}>
                {s.kind === 'thinking' ? '✦' : '⚙'}
              </span>
              <span className="min-w-0">
                <span className="break-words">{stepText(s)}</span>
                {s.detail && s.detail !== s.label && (
                  <span className="block truncate text-[11px]" style={{ color: 'hsl(var(--muted) / 0.8)' }}>
                    {s.detail}
                  </span>
                )}
              </span>
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}

function ModeToggle({ mode, onMode }: { mode: ChatMode; onMode: (m: ChatMode) => void }): JSX.Element {
  const opts: ChatMode[] = ['auto', 'manual']
  return (
    <div className="flex items-center overflow-hidden rounded-full border" style={{ borderColor: 'hsl(var(--border))' }}>
      {opts.map((o) => {
        const on = o === mode
        return (
          <button
            key={o}
            onClick={() => onMode(o)}
            title={o === 'auto' ? t('mode.autoHint') : t('mode.manualHint')}
            className="px-2.5 py-1 text-[11px] active:opacity-70"
            style={on ? { background: 'hsl(var(--primary) / 0.18)', color: 'hsl(var(--primary))' } : { color: 'hsl(var(--muted))' }}
          >
            {o === 'auto' ? `⚙ ${t('mode.auto')}` : t('mode.manual')}
          </button>
        )
      })}
    </div>
  )
}

/** Model picker chip. NOT a native <select>: the native option list is
 *  OS-rendered and ignores the palette (white-on-white on dark devices). */
function ModelSelect({ model, onModel }: { model: ModelChoice; onModel: (m: ModelChoice) => void }): JSX.Element {
  const [open, setOpen] = useState(false)
  const CHOICES: ModelChoice[] = ['default', 'opus', 'sonnet', 'haiku']
  const label = (m: ModelChoice): string => t(`model.${m}`)
  return (
    <div className="relative">
      {open && <div className="fixed inset-0 z-10" onClick={() => setOpen(false)} />}
      <button
        onClick={() => setOpen((o) => !o)}
        aria-label={t('opt.model')}
        aria-haspopup="listbox"
        aria-expanded={open}
        className="flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] active:opacity-70"
        style={{ borderColor: 'hsl(var(--border))', color: 'hsl(var(--muted))' }}
      >
        <span aria-hidden>🧠</span>
        <span style={{ color: 'hsl(var(--fg))' }}>{label(model)}</span>
        <span aria-hidden style={{ fontSize: 9 }}>
          ▾
        </span>
      </button>
      {open && (
        <div
          role="listbox"
          aria-label={t('opt.model')}
          className="absolute bottom-8 left-0 z-20 min-w-[140px] overflow-hidden rounded-xl border py-1"
          style={{ borderColor: 'hsl(var(--border))', background: 'hsl(var(--panel))' }}
        >
          {CHOICES.map((m) => (
            <button
              key={m}
              role="option"
              aria-selected={m === model}
              onClick={() => {
                onModel(m)
                setOpen(false)
              }}
              className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm active:opacity-70"
              style={m === model ? { color: 'hsl(var(--primary))' } : { color: 'hsl(var(--fg))' }}
            >
              <span className="w-3 shrink-0">{m === model ? '✓' : ''}</span>
              {label(m)}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function MicIcon(): JSX.Element {
  return (
    <svg
      viewBox="0 0 24 24"
      width="18"
      height="18"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="9" y="2" width="6" height="12" rx="3" />
      <path d="M5 10a7 7 0 0 0 14 0" />
      <line x1="12" y1="19" x2="12" y2="22" />
    </svg>
  )
}

function Bubble({ m, assistantLabel }: { m: TranscriptMessage; assistantLabel?: string }): JSX.Element {
  const isUser = m.role === 'user'
  return (
    <div className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}>
      <div className={`bubble ${isUser ? 'bubble-user' : 'bubble-assistant'} text-sm`}>
        <div className="mb-1 text-[10px] uppercase tracking-widest" style={{ color: 'hsl(var(--muted))' }}>
          {isUser ? t('role.you') : (assistantLabel ?? t('role.claude'))}
        </div>
        {m.text && <Markdown text={m.text} />}
        {m.tools.length > 0 && (
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {m.tools.map((tool, j) => (
              <span key={j} className="chip">
                ⚙ {tool}
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
