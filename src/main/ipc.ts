import { ipcMain, shell, app, dialog, clipboard, BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { access, stat } from 'fs/promises'
import { homedir } from 'os'
import { isAbsolute, join, relative } from 'path'
import {
  adapterForPath,
  CONNECTORS,
  connectorById,
  connectorInfos,
  defaultConnector,
  enabledConnectors,
  readTranscriptFor
} from './adapters'
import type { ParsedSession, SessionAdapter } from './adapters/types'
import { scanAll, contentSearch, invalidateScanCache } from './lib/sessions'
import {
  trashSession,
  deleteSessionPermanently,
  listTrash,
  restoreTrash,
  deleteFromTrash,
  emptyTrash
} from './lib/trash'
import { setCustom, setProjectHidden, getSettings, setSettings, getTerminals, setTerminals, type SessionCustom, type Settings, type TerminalState } from './lib/meta'
import { getProfile, setProfile, type ProjectProfile } from './lib/projectProfile'
import { refreshTrayMenu } from './lib/tray'
import { openExternalTerminal } from './lib/terminal'
import { createPty, writePty, resizePty, killPty, killAllPty, ptyStatus } from './lib/pty'
import { sessionStateSettingsPath } from './lib/sessionState'
import { chatAvailable, chatSend, chatPermission, chatInterrupt } from './chat/desktop'
import { ollamaModelInfos, ollamaNewChat, ollamaSend, ollamaInterrupt } from './chat/ollama'
import { universalHandoff, universalInterrupt, universalNewChat, universalSend } from './chat/universal'
import { deleteRoutine, listRoutines, runRoutine, saveRoutine, type Routine } from './lib/routines'
import { listPins, togglePin } from './lib/pins'
import type { MessagePin } from '../shared/types'
import { detectIde, openInIde } from './lib/ide'
import { enableMobile, disableMobile, mobileStatus, rotateMobileIdentity, generateWireguard, saveWireguardPcConfig } from './mobile'
import type { WgOptions } from './mobile/wireguard'
import { resolveClaude, installClaude, updateClaude } from './mobile/claudeBin'
import { setLiveDockSessions } from './mobile/dockState'
import { desktopReclaim } from './mobile/control'
import { logger } from './lib/logger'

interface TrashPayload {
  filePath: string
  projectDir: string
  title: string
  cwd: string | null
  sizeBytes: number
}

type TerminalKind = 'resume' | 'new'
interface TerminalTarget {
  kind: TerminalKind
  session?: ParsedSession & { connectorId?: string }
  cwd?: string
  connectorId?: string
}

/** Resolve which connector a terminal target belongs to: a resume uses its
 *  session's connector, a new session its target connector, else the default. */
function connectorForTarget(target: TerminalTarget): SessionAdapter {
  const id = target.kind === 'resume' ? target.session?.connectorId : target.connectorId
  return connectorById(id) ?? defaultConnector()
}

function specFor(target: TerminalTarget): ReturnType<SessionAdapter['resumeSpec']> {
  const a = connectorForTarget(target)
  if (target.kind === 'new') return a.newSessionSpec(target.cwd || process.cwd())
  if (!target.session) throw new Error('resume: session manquante')
  return a.resumeSpec(target.session)
}

// Channels whose payload is too chatty/sensitive to log on every call.
const NOISY = new Set(['pty:write', 'pty:resize'])

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function summarize(channel: string, args: any[], r: any): unknown {
  switch (channel) {
    case 'sessions:scan':
      return { sessions: r?.sessions?.length, projects: r?.projects?.length, bytes: r?.stats?.totalBytes }
    case 'content:search':
      return { q: args[0], hits: Array.isArray(r) ? r.length : 0 }
    case 'sessions:transcript':
      return { msgs: Array.isArray(r) ? r.length : 0 }
    case 'sessions:transcriptIfChanged':
      return r ? { msgs: r.messages?.length } : { fresh: true }
    case 'session:trash':
      return { file: args[0]?.filePath }
    case 'session:deletePermanent':
      return { file: args[0] }
    case 'pty:create':
      return { kind: args[0]?.kind, id: r?.id ?? null }
    case 'pty:kill':
      return { id: args[0] }
    case 'terminal:external':
      return { kind: args[0]?.kind, ok: r?.ok, via: r?.via }
    case 'meta:setCustom':
      return { id: args[0], patch: args[1] }
    case 'settings:set':
      return args[0]
    default:
      return undefined
  }
}

/** ipcMain.handle with automatic debug logging (timing, summary, errors). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function handle(channel: string, fn: (e: IpcMainInvokeEvent, ...args: any[]) => unknown): void {
  ipcMain.handle(channel, async (e, ...args) => {
    const t = Date.now()
    try {
      const r = await fn(e, ...args)
      const ms = Date.now() - t
      // Transcript reads fire once per open chat tab on every library refresh —
      // only the slow ones carry diagnostic signal, the rest is pure log spam.
      const boring = channel.startsWith('sessions:transcript') && ms < 250
      if (!NOISY.has(channel) && !boring) logger.debug('ipc', `${channel} (${ms}ms)`, summarize(channel, args, r))
      return r
    } catch (err) {
      logger.error('ipc', `${channel} FAILED`, err instanceof Error ? (err.stack ?? err.message) : String(err))
      throw err
    }
  })
}

export function registerIpc(): void {
  handle('app:info', async () => {
    const def = defaultConnector()
    const disabled = new Set((await getSettings()).disabledConnectors)
    return {
      platform: process.platform,
      version: app.getVersion(),
      adapter: def.id,
      adapterLabel: def.label,
      claudeRoot: def.rootDir(),
      connectors: connectorInfos(disabled),
      pty: ptyStatus(),
      ide: detectIde()
    }
  })

  handle('sessions:scan', async () => {
    const disabled = new Set((await getSettings()).disabledConnectors)
    return scanAll(enabledConnectors(disabled))
  })
  handle('sessions:transcript', (_e, filePath: string) => readTranscriptFor(filePath))
  // Etag-gated transcript read: every open chat tab refreshes on each
  // 'sessions:changed', but most tabs' files HAVEN'T changed — this costs a
  // stat instead of a full re-parse + IPC of thousands of messages.
  handle('sessions:transcriptIfChanged', async (_e, filePath: string, etag: string | null) => {
    const st = await stat(filePath).catch(() => null)
    if (!st) return null
    const next = `${st.mtimeMs}:${st.size}`
    if (etag && etag === next) return null
    return { etag: next, messages: await readTranscriptFor(filePath) }
  })
  handle('content:search', (_e, query: string) => contentSearch(query))

  // Mutations the next scan must see immediately (the short scan-reuse window
  // would otherwise serve a result from just before the change).
  const fresh = async <T>(p: Promise<T> | T): Promise<T> => {
    const r = await p
    invalidateScanCache()
    return r
  }

  handle('session:trash', (_e, p: TrashPayload) =>
    fresh(trashSession(p.filePath, { projectDir: p.projectDir, title: p.title, cwd: p.cwd, sizeBytes: p.sizeBytes }))
  )
  handle('session:deletePermanent', (_e, filePath: string) => fresh(deleteSessionPermanently(filePath)))

  handle('trash:list', () => listTrash())
  handle('trash:restore', (_e, trashId: string) => fresh(restoreTrash(trashId)))
  handle('trash:delete', (_e, trashId: string) => deleteFromTrash(trashId))
  handle('trash:empty', () => emptyTrash())

  handle('meta:setCustom', (_e, id: string, patch: SessionCustom) => fresh(setCustom(id, patch)))
  handle('meta:setProjectHidden', (_e, projectDir: string, hidden: boolean) => fresh(setProjectHidden(projectDir, hidden)))

  handle('settings:get', () => getSettings())
  handle('terminals:get', () => getTerminals())
  handle('terminals:save', (_e, state: TerminalState) => setTerminals(state))
  handle('settings:set', async (_e, patch: Partial<Settings>) => {
    // Disabling EVERY connector would leave nothing to scan or launch — clamp
    // the patch (the UI prevents it too; this guards direct/stale writes).
    if (patch.disabledConnectors) {
      const known = patch.disabledConnectors.filter((id) => CONNECTORS.some((c) => c.id === id))
      patch = { ...patch, disabledConnectors: known.length >= CONNECTORS.length ? [] : known }
    }
    const next = await setSettings(patch)
    void refreshTrayMenu() // tray labels follow the language setting
    return next
  })

  handle('mobile:status', () => mobileStatus())
  handle('mobile:enable', async (_e, port?: number) => {
    const p = port ?? (await getSettings()).mobilePort
    await setSettings({ mobileAccess: true, mobilePort: p })
    return enableMobile(p)
  })
  handle('mobile:disable', async () => {
    await setSettings({ mobileAccess: false })
    await disableMobile()
    return mobileStatus()
  })
  handle('mobile:rotate', () => rotateMobileIdentity())
  handle('mobile:claudeInfo', () => resolveClaude())
  handle('mobile:claudeInstall', () => installClaude())
  handle('mobile:claudeUpdate', () => updateClaude())
  handle('mobile:wgGenerate', (_e, opts: WgOptions) => generateWireguard(opts))
  handle('mobile:wgSaveConfig', (_e, text: string) => saveWireguardPcConfig(text))
  ipcMain.on('mobile:setLiveSessions', (_e, ids: string[]) => setLiveDockSessions(Array.isArray(ids) ? ids : []))
  // Desktop user clicked "Reprendre" on a tab paused by a phone: reclaim control
  // (the renderer reloads the pty, which re-resumes and picks up the phone's turns).
  ipcMain.on('mobile:reclaim', (_e, sessionId: string) => {
    if (typeof sessionId === 'string') desktopReclaim(sessionId, { notifyPhone: true })
  })

  // Interactive desktop chat. Routed by the session file's owning connector:
  // managed conversations (Ollama, universal) go to their own driver, everything
  // else to the Claude Agent SDK. Events stream back on 'chat:event' either way,
  // and message content always comes from the transcript tail.
  handle('chat:available', () => chatAvailable())
  ipcMain.on(
    'chat:send',
    (
      e,
      args: {
        sessionId: string
        cwd: string | null
        text: string
        filePath?: string
        engine?: 'claude-code' | 'ollama'
        retry?: boolean
      }
    ) => {
      const owner = args.filePath ? adapterForPath(args.filePath).id : 'claude-code'
      if (args.filePath && owner === 'ollama') {
        void ollamaSend(e.sender, { sessionId: args.sessionId, filePath: args.filePath, text: args.text })
      } else if (args.filePath && owner === 'cogpit-chat') {
        void universalSend(e.sender, {
          sessionId: args.sessionId,
          filePath: args.filePath,
          text: args.text,
          engine: args.engine,
          retry: args.retry
        })
      } else {
        void chatSend(e.sender, args)
      }
    }
  )
  ipcMain.on('chat:permission', (_e, id: string, allow: boolean) => chatPermission(id, allow))
  ipcMain.on('chat:interrupt', (_e, sessionId: string) => {
    chatInterrupt(sessionId)
    ollamaInterrupt(sessionId)
    universalInterrupt(sessionId)
  })

  // Managed local-model connector (Ollama).
  handle('ollama:models', () => ollamaModelInfos())
  handle('ollama:new', async (e, args: { cwd: string; model: string }) => {
    const res = await fresh(ollamaNewChat(args.cwd, args.model))
    // The scan has a brand-new file to pick up — refresh the session list.
    if (!e.sender.isDestroyed()) e.sender.send('sessions:changed')
    return res
  })

  // Pinned messages (#73): per-conversation bookmarks, stored in userData.
  handle('pins:list', (_e, sessionId: string) => listPins(sessionId))
  handle('pins:toggle', (_e, args: { sessionId: string; pin: MessagePin }) => togglePin(args.sessionId, args.pin))

  // Scheduled routines (phase 3 of #62): CRUD + run-now. Each run creates a
  // universal conversation tagged with the routine name.
  handle('routines:list', () => listRoutines())
  handle('routines:save', (_e, r: Partial<Routine> & { name: string; cwd: string; prompt: string }) => saveRoutine(r))
  handle('routines:delete', (_e, id: string) => deleteRoutine(id))
  handle('routines:run', (_e, id: string) => {
    void runRoutine(id)
  })

  // Universal multi-engine conversations (phase 2 of #62).
  handle('uni:new', async (e, args: { cwd: string; engine: 'claude-code' | 'ollama'; model?: string | null }) => {
    const res = await fresh(universalNewChat(args.cwd, args.engine, args.model ?? null))
    if (!e.sender.isDestroyed()) e.sender.send('sessions:changed')
    return res
  })
  handle('uni:handoff', async (e, args: { filePath: string; cwd: string | null; title: string }) => {
    const res = await fresh(universalHandoff(args))
    if (!e.sender.isDestroyed()) e.sender.send('sessions:changed')
    return res
  })

  handle('terminal:spec', (_e, target: TerminalTarget) => specFor(target))
  handle('terminal:external', (_e, target: TerminalTarget) => openExternalTerminal(specFor(target)))

  handle('pty:status', () => ptyStatus())
  handle('pty:killAll', () => killAllPty())
  handle('pty:create', (e: IpcMainInvokeEvent, target: TerminalTarget, size?: { cols: number; rows: number }) => {
    const spec = specFor(target)
    const sender = e.sender
    // Inject cogpit's state-detection hooks so the UI can show each session's live
    // state. The connector decides how (Claude Code: `claude --settings <file>`);
    // graceful no-op when the hook assets couldn't be written or the CLI has none.
    const settingsFile = sessionStateSettingsPath()
    const connector = connectorForTarget(target)
    const initialCommand =
      settingsFile && connector.withHookSettings
        ? connector.withHookSettings(spec.display, settingsFile)
        : spec.display
    logger.info('pty', 'create', { kind: target.kind, cwd: spec.cwd, cmd: initialCommand, size })
    const res = createPty({
      cwd: spec.cwd,
      initialCommand,
      cols: size?.cols,
      rows: size?.rows,
      onData: (id, data) => {
        if (!sender.isDestroyed()) sender.send('pty:data', { id, data })
      },
      onExit: (id, code) => {
        logger.info('pty', 'exit', { id, code })
        if (!sender.isDestroyed()) sender.send('pty:exit', { id, code })
      }
    })
    return res
  })
  handle('pty:write', (_e, id: string, data: string) => writePty(id, data))
  handle('pty:resize', (_e, id: string, cols: number, rows: number) => resizePty(id, cols, rows))
  handle('pty:kill', (_e, id: string) => killPty(id))

  handle('shell:openPath', (_e, p: string) =>
    shell.openPath(p.startsWith('~') ? join(homedir(), p.slice(1)) : p)
  )
  handle('shell:showItem', (_e, path: string) => shell.showItemInFolder(path))
  // Only http(s) — never hand arbitrary schemes from terminal output to the OS.
  handle('shell:openUrl', (_e, url: string) => {
    if (/^https?:\/\//i.test(url)) return shell.openExternal(url)
    return Promise.resolve()
  })
  // Resolve a terminal-detected path candidate (absolute, ~, or cwd-relative) and
  // return its absolute path IF it exists — so only real files/dirs become links.
  handle('fs:resolvePath', async (_e, cwd: string | null, candidate: string): Promise<string | null> => {
    try {
      let p = candidate.startsWith('~') ? join(homedir(), candidate.slice(1)) : candidate
      if (!isAbsolute(p)) {
        if (!cwd) return null
        p = join(cwd, p)
      }
      // NEVER probe UNC / network paths: a dead SMB share makes the fs call block for
      // ~21s and freeze the whole app (this fires on every terminal hover). Reject them.
      if (p.startsWith('\\\\') || p.startsWith('//')) return null
      // Async existence check with a hard timeout, so a slow/offline local path can
      // never stall the main process either.
      const exists = await Promise.race([
        access(p).then(
          () => true,
          () => false
        ),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 400))
      ])
      return exists ? p : null
    } catch {
      return null
    }
  })
  handle('ide:open', (_e, cwd: string) => openInIde(cwd))

  handle('clipboard:read', () => clipboard.readText())
  handle('clipboard:write', (_e, text: string) => clipboard.writeText(text))

  handle('window:minimize', (e) => BrowserWindow.fromWebContents(e.sender)?.minimize())
  handle('window:maximizeToggle', (e) => {
    const w = BrowserWindow.fromWebContents(e.sender)
    if (w) (w.isMaximized() ? w.unmaximize() : w.maximize())
  })
  handle('window:close', (e) => BrowserWindow.fromWebContents(e.sender)?.close())
  handle('window:isMaximized', (e) => BrowserWindow.fromWebContents(e.sender)?.isMaximized() ?? false)

  handle('dialog:pickFolder', async () => {
    const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? undefined
    const res = await dialog.showOpenDialog(win!, {
      properties: ['openDirectory'],
      title: 'Choose a folder for the new session'
    })
    return res.canceled || res.filePaths.length === 0 ? null : res.filePaths[0]
  })

  // Context-file picker for the project AI profile: returns paths RELATIVE to
  // the project folder when inside it (portable), absolute otherwise.
  handle('dialog:pickFiles', async (_e, baseDir: string) => {
    const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? undefined
    const res = await dialog.showOpenDialog(win!, {
      properties: ['openFile', 'multiSelections'],
      defaultPath: baseDir,
      title: 'Choose default context files'
    })
    if (res.canceled) return []
    return res.filePaths.map((p) => {
      const rel = relative(baseDir, p)
      return rel.startsWith('..') || isAbsolute(rel) ? p : rel.replace(/\\/g, '/')
    })
  })

  // Project AI profile (universal instructions + default context per folder).
  handle('profile:get', (_e, cwd: string) => getProfile(cwd))
  handle('profile:set', (_e, cwd: string, profile: ProjectProfile) => setProfile(cwd, profile))

  // Fire-and-forget logging from the renderer.
  ipcMain.on('log:renderer', (_e, level: string, scope: string, msg: string, data?: unknown) => {
    const fn =
      level === 'error'
        ? logger.error
        : level === 'warn'
          ? logger.warn
          : level === 'info'
            ? logger.info
            : logger.debug
    fn(`renderer:${scope}`, msg, data)
  })
}
