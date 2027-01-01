/**
 * The renderer <-> main contract. These are the shapes that cross the IPC
 * boundary (serialised as JSON), consumed by the preload bridge and the React UI.
 * The main process produces structurally-matching objects.
 */

export type TitleSource = 'aiTitle' | 'summary' | 'firstMessage' | 'none'

/** A connector = an agent CLI (or local model) Cogpit can list sessions for.
 *  'scanner' reads the CLI's session files; 'managed' = Cogpit owns the store. */
export type ConnectorKind = 'scanner' | 'managed'

export interface ConnectorInfo {
  id: string
  label: string
  kind: ConnectorKind
  available: boolean
  /** User toggle (Settings): disabled connectors are neither scanned nor offered. */
  enabled: boolean
  /** A NEW session can be started here (CLI on PATH / managed engine ready). */
  launchable: boolean
}

/** Aggregated token usage for a session + an estimated list-price cost.
 *  Mirror of the main shape in `src/main/adapters/types.ts`. Cost is an estimate
 *  (Anthropic public list prices) — see `src/main/lib/pricing.ts`. */
export interface TokenUsage {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  /** 5-minute + 1-hour cache writes combined. */
  cacheWriteTokens: number
  /** input + output + cacheRead + cacheWrite. */
  totalTokens: number
  /** Estimated USD at list prices; null when no model in the session could be priced. */
  costUsd: number | null
  /** Distinct raw model ids seen. */
  models: string[]
}

export interface ParsedSession {
  id: string
  filePath: string
  projectDir: string
  cwd: string | null
  projectName: string
  title: string
  titleSource: TitleSource
  gitBranch: string | null
  version: string | null
  messageCount: number
  createdAt: string | null
  updatedAt: string | null
  sizeBytes: number
  isAgent: boolean
  /** False when this CLI has no way to reopen the conversation (sub-agent
   *  transcripts, Antigravity conversations without the agy binary…) — the UI
   *  then offers no Resume. */
  resumable: boolean
  firstPrompt: string | null
  /** Token usage + estimated cost, aggregated from the session's assistant turns. */
  usage: TokenUsage
}

export interface SessionCustom {
  customTitle?: string | null
  pinned?: boolean
  favorite?: boolean
  hidden?: boolean
}

export interface SessionSummary extends ParsedSession, SessionCustom {
  displayTitle: string
  /** Stable project identity = real cwd (falls back to the encoded dir). Groups
   *  sessions of the same folder even when Claude filed them under two dirs. */
  projectKey: string
  /** Which connector (CLI) this session belongs to, e.g. "claude-code". */
  connectorId: string
}

export interface ProjectSummary {
  key: string
  projectDir: string
  name: string
  cwd: string | null
  count: number
  agentCount: number
  lastActivity: string | null
  sizeBytes: number
  hidden: boolean
  /** Connector ids that contributed sessions to this project (usually one). */
  connectors: string[]
  /** Estimated list-price cost summed across the project's sessions (USD). */
  costUsd: number
  /** Total tokens (input + output + cache) across the project's sessions. */
  totalTokens: number
}

/** Universal project AI profile ("dossier universel"): instructions + default
 *  context applied to every engine — materialized as AGENTS.md/CLAUDE.md/
 *  GEMINI.md managed blocks for the CLIs, injected as a system message for the
 *  managed Ollama engine. Stored in userData, never in the repo. */
export interface ProjectProfile {
  instructions: string
  /** Project-relative paths joined as default context. */
  contextFiles: string[]
  /** Which instruction files to materialize in the project folder. */
  targets: { agents: boolean; claude: boolean; gemini: boolean }
  /** Preferred connector for new conversations (null = ask every time). */
  defaultConnector: string | null
  /** Preferred Ollama model when the connector is 'ollama'. */
  defaultModel: string | null
  updatedAt: string
}

/** A scheduled routine (phase 3): a prompt run on a schedule in a project
 *  folder by an engine; each run creates a universal conversation. */
export interface Routine {
  id: string
  name: string
  cwd: string
  engine: 'claude-code' | 'ollama'
  /** Ollama model for ollama runs (null = Settings default). */
  model: string | null
  prompt: string
  schedule: {
    kind: 'interval' | 'daily'
    /** interval: every N hours (>= 1). */
    hours?: number
    /** daily: local "HH:MM". */
    time?: string
  }
  enabled: boolean
  createdAt: string
  lastRunAt: string | null
  lastStatus: 'ok' | 'error' | null
  lastError: string | null
}

/** One model served by an Ollama endpoint (/api/tags), described well enough
 *  for the pickers to hint at what it's good for. */
export interface OllamaModelInfo {
  name: string
  sizeBytes: number
  /** e.g. "7.6B" — from the endpoint's details, null when unknown. */
  paramSize: string | null
  family: string | null
}

export interface Stats {
  totalSessions: number
  totalAgents: number
  totalBytes: number
  projectCount: number
  lastActivity: string | null
  /** Estimated list-price cost summed across every session in the scan (USD). */
  totalCostUsd: number
  /** Total tokens across every session in the scan. */
  totalTokens: number
}

export interface ScanResult {
  sessions: SessionSummary[]
  projects: ProjectSummary[]
  stats: Stats
  generatedAt: string
  adapter: string
}

/** A pinned message inside one conversation (#73). Lives in the app's userData
 *  (pins.json) — the source `.jsonl` is NEVER touched. The anchor is
 *  `<index>:<contentHash>` computed renderer-side: the index locates the message
 *  fast, the hash survives the list shifting (the conversation growing or the
 *  transcript being re-read) by allowing a full rescan on mismatch. */
export interface MessagePin {
  anchor: string
  /** Position in the rendered message list at pin time (a hint, not a truth). */
  index: number
  role: string
  /** First characters of the message text — keeps the pins panel readable even
   *  if the message can no longer be located. */
  excerpt: string
  pinnedAt: string
}

export interface TranscriptMessage {
  role: 'user' | 'assistant' | 'system'
  text: string
  timestamp: string | null
  tools: string[]
}

export type ThemeMode = 'system' | 'dark' | 'light'
export type TerminalMode = 'integrated' | 'external'
export type Palette = 'amber' | 'pipboy' | 'rose'
export type DisplayFont = 'oxanium' | 'orbitron' | 'chakra' | 'pressstart' | 'vt323'
export type FontScale = 'sm' | 'md' | 'lg'
export type LanguageSetting = 'auto' | 'fr' | 'en'

export interface Settings {
  theme: ThemeMode
  palette: Palette
  displayFont: DisplayFont
  fontScale: FontScale
  language: LanguageSetting
  showAgents: boolean
  showHidden: boolean
  terminalMode: TerminalMode
  groupByProject: boolean
  confirmPermanentDelete: boolean
  /** Show running sessions as a WhatsApp-style chat (driven via the Agent SDK)
   *  instead of the terminal. Off by default. */
  chatMode: boolean
  /** Mobile companion bridge: serve the phone app + encrypted WS on the LAN. */
  mobileAccess: boolean
  mobilePort: number
  /** Ollama endpoint for the managed local-model connector. */
  ollamaUrl: string
  /** Default model for new managed conversations (from the endpoint's /api/tags). */
  ollamaModel: string
  /** Read-only repo tools (list/read/grep, sandboxed to the conversation's cwd)
   *  offered to local models that support tool calling. */
  ollamaTools: boolean
  /** Connector ids the user switched off (never all of them — the UI and the
   *  main process both keep at least one enabled). */
  disabledConnectors: string[]
  /** Desktop notification when a working session finishes or waits for input
   *  while the window isn't focused. */
  notifyOnIdle: boolean
  /** Daily estimated-cost alert threshold in USD (0 = off). */
  dailyBudgetUsd: number
}

/** Status of the mobile companion bridge, surfaced in Settings. */
export interface MobileStatus {
  running: boolean
  port: number | null
  /** Pairing URLs (one per LAN address); the first backs the QR code. */
  urls: string[]
  /** data: URL of the pairing QR (points at urls[0]), or null. */
  qrDataUrl: string | null
  clients: number
  interactive: boolean
}

/** Options for generating a peer-to-peer WireGuard tunnel (no account/server). */
export interface WireguardOptions {
  /** reachable PC address for the phone's Endpoint (public IP or DDNS host). */
  endpointHost: string
  listenPort?: number
  subnet?: string
}

/** Everything the UI needs to walk a user through the WireGuard setup. */
export interface WireguardResult {
  endpointHost: string
  listenPort: number
  pcIp: string
  phoneIp: string
  cogpitPort: number
  pcConfig: string
  phoneConfig: string
  /** data: URL — QR of the phone config, scanned by the WireGuard mobile app. */
  phoneConfigQr: string
  /** Cogpit pairing URL over the tunnel (dials the PC's WireGuard IP). */
  pairingUrl: string
  /** data: URL — QR of the pairing URL, scanned in Cogpit once the tunnel is up. */
  pairingQr: string
}

/** A session control handoff between the desktop dock and a phone. */
export interface MobileControlEvent {
  sessionId: string
  /** 'mobile' = a phone took the session over (pause the tab); 'desktop' = reclaimed (reload it). */
  controlledBy: 'mobile' | 'desktop'
  /** phone label (e.g. "mobile 192.168.1.42"), set when controlledBy === 'mobile'. */
  device?: string
}

/** The `claude` CLI as resolved on this machine (for interactive mobile use). */
export interface ClaudeInfo {
  found: boolean
  path: string | null
  version: string | null
}

export interface TrashEntry {
  trashId: string
  originalPath: string
  fileName: string
  projectDir: string
  title: string
  cwd: string | null
  sizeBytes: number
  trashedAt: string
}

export interface ResumeSpec {
  command: string
  args: string[]
  cwd: string
  display: string
}

export interface LaunchResult {
  ok: boolean
  via: string
}

export interface PtyStatus {
  available: boolean
  error: string | null
}

export interface AppInfo {
  platform: string
  version: string
  /** Default connector id/label/root (back-compat; = the first available connector). */
  adapter: string
  adapterLabel: string
  claudeRoot: string
  /** Every connector Cogpit knows about + whether it's usable on this machine. */
  connectors: ConnectorInfo[]
  pty: PtyStatus
  ide: { cursor: boolean; code: boolean }
}

export interface TerminalTarget {
  kind: 'resume' | 'new'
  session?: SessionSummary
  cwd?: string
  /** Connector for a 'new' session; a 'resume' uses its session's connectorId.
   *  Omitted → the default connector (keeps single-connector behaviour). */
  connectorId?: string
}

/** A dock terminal persisted across restarts/reloads — enough to re-create it. */
export interface PersistedTerminal {
  key: string
  kind: 'resume' | 'new'
  sessionId?: string
  cwd?: string
  title: string
}

export interface TerminalState {
  list: PersistedTerminal[]
  activeKey: string | null
}

/** Live execution state of a running session, derived from Claude Code hooks.
 *  `idle` = waiting for you (nothing running), `working` = Claude is thinking /
 *  running tools, `waiting` = Claude needs you (a permission prompt). */
export type SessionState = 'idle' | 'working' | 'waiting'

export interface SessionStateEvent {
  sessionId: string
  state: SessionState
}

/** A tool-permission request raised while the desktop chat drives a session. */
export interface ChatPermissionRequest {
  id: string
  tool: string
  input: unknown
}

/** Driving-state signals streamed from the desktop chat engine to the renderer.
 *  The message content itself is rendered from the transcript tail, not from here. */
export type ChatEvent =
  | { sessionId: string; kind: 'busy'; busy: boolean }
  | { sessionId: string; kind: 'permission'; id: string; tool: string; input: unknown }
  | { sessionId: string; kind: 'error'; text: string }
  // A universal conversation's engine failed on a limit-shaped error: the UI
  // proposes continuing on `next` (one tap re-runs the same turn there).
  | { sessionId: string; kind: 'limit'; engine: 'claude-code' | 'ollama'; next: 'claude-code' | 'ollama' }

export interface TrashPayload {
  filePath: string
  projectDir: string
  title: string
  cwd: string | null
  sizeBytes: number
}

export interface PtyDataEvent {
  id: string
  data: string
}
export interface PtyExitEvent {
  id: string
  code: number
}

export interface CogpitApi {
  info(): Promise<AppInfo>
  scan(): Promise<ScanResult>
  transcript(filePath: string): Promise<TranscriptMessage[]>
  /** Etag-gated read: null when the file hasn't changed since `etag` — a cheap
   *  stat instead of re-parsing thousands of messages per library refresh. */
  transcriptIfChanged(
    filePath: string,
    etag: string | null
  ): Promise<{ etag: string; messages: TranscriptMessage[] } | null>
  /** Full-text search in conversation content; returns matching session ids. */
  contentSearch(query: string): Promise<string[]>
  trashSession(payload: TrashPayload): Promise<TrashEntry>
  deletePermanent(filePath: string): Promise<void>
  trash: {
    list(): Promise<TrashEntry[]>
    restore(trashId: string): Promise<void>
    delete(trashId: string): Promise<void>
    empty(): Promise<void>
  }
  setCustom(id: string, patch: SessionCustom): Promise<SessionCustom>
  setProjectHidden(projectDir: string, hidden: boolean): Promise<void>
  getSettings(): Promise<Settings>
  setSettings(patch: Partial<Settings>): Promise<Settings>
  terminals: {
    get(): Promise<TerminalState>
    save(state: TerminalState): Promise<void>
  }
  terminalSpec(target: TerminalTarget): Promise<ResumeSpec>
  openExternal(target: TerminalTarget): Promise<LaunchResult>
  pty: {
    status(): Promise<PtyStatus>
    create(target: TerminalTarget, size?: { cols: number; rows: number }): Promise<{ id: string } | null>
    write(id: string, data: string): Promise<void>
    resize(id: string, cols: number, rows: number): Promise<void>
    kill(id: string): Promise<void>
    killAll(): Promise<void>
    onData(cb: (e: PtyDataEvent) => void): () => void
    onExit(cb: (e: PtyExitEvent) => void): () => void
  }
  openPath(path: string): Promise<string>
  showItem(path: string): Promise<void>
  openUrl(url: string): Promise<void>
  /** Resolve a path candidate against cwd; returns the absolute path if it exists. */
  resolvePath(cwd: string | null, candidate: string): Promise<string | null>
  openInIde(cwd: string): Promise<boolean>
  pickFolder(): Promise<string | null>
  /** Multi-file picker for profile context files, relative to `baseDir` when inside it. */
  pickFiles(baseDir: string): Promise<string[]>
  profile: {
    get(cwd: string): Promise<ProjectProfile | null>
    set(cwd: string, profile: ProjectProfile): Promise<{ written: string[]; removed: string[] }>
  }
  clipboard: {
    read(): Promise<string>
    write(text: string): Promise<void>
  }
  win: {
    minimize(): Promise<void>
    maximizeToggle(): Promise<void>
    close(): Promise<void>
    isMaximized(): Promise<boolean>
    onMaximized(cb: (maximized: boolean) => void): () => void
  }
  onSessionsChanged(cb: () => void): () => void
  /** Live session-state updates (idle/working/waiting), derived from Claude Code
   *  hooks injected into cogpit-launched sessions. Optional: an older preload
   *  (pre-hooks) simply never fires it, so callers optional-chain this. */
  onSessionState?(cb: (e: SessionStateEvent) => void): () => void
  /** Interactive desktop chat: drive a running session via the Agent SDK. The
   *  transcript renders the messages; these calls handle input + permissions.
   *  Optional — absent on an older preload. */
  chat?: {
    available(): Promise<boolean>
    /** `filePath` routes the message to the owning engine: a managed store path
     *  goes to its driver (Ollama / universal), anything else to the Claude
     *  Agent SDK. `engine` switches a universal conversation's engine for this
     *  and later turns; `retry` re-runs the LAST user turn (failover) instead
     *  of appending a new one. */
    send(args: {
      sessionId: string
      cwd: string | null
      text: string
      filePath?: string
      engine?: 'claude-code' | 'ollama'
      retry?: boolean
    }): void
    permission(id: string, allow: boolean): void
    interrupt(sessionId: string): void
  }
  onChat?(cb: (e: ChatEvent) => void): () => void
  /** Per-conversation pinned messages (#73). Optional on older preloads. */
  pins?: {
    list(sessionId: string): Promise<MessagePin[]>
    /** Adds the pin, or removes it when one with the same anchor exists.
     *  Returns the session's updated pin list. */
    toggle(sessionId: string, pin: MessagePin): Promise<MessagePin[]>
  }
  /** Scheduled routines (phase 3). Optional on older preloads. */
  routines?: {
    list(): Promise<Routine[]>
    save(r: Partial<Routine> & { name: string; cwd: string; prompt: string }): Promise<Routine>
    delete(id: string): Promise<void>
    run(id: string): Promise<void>
  }
  /** Universal multi-engine conversations (phase 2). Optional on older preloads. */
  uni?: {
    create(args: { cwd: string; engine: 'claude-code' | 'ollama'; model?: string | null }): Promise<{
      sessionId: string
      filePath: string
    }>
    /** Seed a universal conversation from an existing session (handoff). */
    handoff(args: { filePath: string; cwd: string | null; title: string }): Promise<{
      sessionId: string
      filePath: string
    }>
  }
  /** Managed local-model connector (Ollama): Cogpit owns these conversations.
   *  Optional — absent on an older preload. */
  ollama?: {
    /** Models served by the configured endpoint (throws when unreachable). */
    models(): Promise<OllamaModelInfo[]>
    /** Create an empty managed conversation in the given folder. */
    newChat(cwd: string, model: string): Promise<{ sessionId: string; filePath: string }>
  }
  /** Mobile companion bridge control (LAN-only, E2E encrypted). */
  mobile: {
    status(): Promise<MobileStatus>
    enable(port?: number): Promise<MobileStatus>
    disable(): Promise<MobileStatus>
    rotate(): Promise<MobileStatus>
    claudeInfo(): Promise<ClaudeInfo>
    claudeInstall(): Promise<{ ok: boolean; output: string }>
    claudeUpdate(): Promise<{ ok: boolean; output: string }>
    /** Push the ids of sessions open in the dock, so the bridge can coordinate takeover. */
    setLiveSessions(ids: string[]): void
    /** Reclaim a session a phone took over; the renderer reloads its dock tab. */
    reclaim(sessionId: string): void
    /** Control handoffs from the bridge: a phone took a session over, or the desktop reclaimed it. */
    onControl(cb: (e: MobileControlEvent) => void): () => void
    /** Generate a peer-to-peer WireGuard tunnel + QR codes for off-LAN access. */
    wireguard: {
      generate(opts: WireguardOptions): Promise<WireguardResult>
      /** Write the PC config to userData, reveal it, and return its path. */
      saveConfig(text: string): Promise<string>
    }
  }
  /** Fire-and-forget debug log forwarded to the main-process log file (dev). */
  log(level: 'debug' | 'info' | 'warn' | 'error', scope: string, msg: string, data?: unknown): void
}
