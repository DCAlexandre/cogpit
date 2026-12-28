/**
 * The mobile bridge server: serves the built mobile web app over HTTP and a
 * WebSocket endpoint at /ws. Every WS connection runs the Noise-style handshake
 * (responder role), then speaks the encrypted application protocol. Reuses the
 * desktop's session scan / transcript reader; tails the open transcript for live
 * updates. LAN-only by design; the payload is E2E encrypted regardless.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'http'
import { BrowserWindow } from 'electron'
import { WebSocketServer, type WebSocket } from 'ws'
import { readFile } from 'fs/promises'
import { watchFile, unwatchFile } from 'fs'
import { join, normalize, resolve, extname } from 'path'
import { responder, type SecureChannel } from '../../shared/mobile/crypto'
import type { Attachment, ChatMode, ClientMsg, ServerMsg } from '../../shared/mobile/messages'
import { contentSearch, invalidateScanCache, scanAll } from '../lib/sessions'
import { claudeCodeAdapter } from '../adapters/claudeCode'
import { adapterForPath, enabledConnectors, isKnownSessionPath, readTranscriptFor } from '../adapters'
import { getSettings, setCustom, type SessionCustom } from '../lib/meta'
import { ollamaModelInfos, ollamaNewChat, ollamaRun, ollamaInterrupt } from '../chat/ollama'
import { universalInterrupt, universalRun } from '../chat/universal'
import { chatPermission } from '../chat/desktop'
import { liveDockSessions } from './dockState'
import { logger } from '../lib/logger'

export interface InteractionEngine {
  /** `file`/`sessionId` absent = start a NEW conversation in `cwd` (the engine
   *  answers with a 'started' message once the fresh session's identity is known). */
  send(args: {
    conn: Conn
    file?: string
    sessionId?: string
    cwd: string | null
    text: string
    attachments?: Attachment[]
    mode?: ChatMode
    model?: string | null
  }): void
  permission(conn: Conn, id: string, allow: boolean): void
  interrupt(conn: Conn): void
  close(conn: Conn): void
}

export interface BridgeOptions {
  port: number
  staticDir: string
  identity: { priv: Uint8Array; pub: Uint8Array; psk: Uint8Array }
  hostName: string
  onClientsChange?: (n: number) => void
  interaction?: InteractionEngine
}

export interface BridgeHandle {
  port: number
  close: () => Promise<void>
  broadcast: (msg: ServerMsg) => void
  clients: () => number
}

export interface Conn {
  id: number
  /** human label for this phone (remote IP), shown on a paused desktop tab */
  label: string
  ws: WebSocket
  channel: SecureChannel | null
  watchedFile: string | null
  watchListener: (() => void) | null
  sentCount: number
  /** Managed Ollama turn in flight for this phone (abort target for interrupt). */
  ollamaSessionId?: string | null
  /** Send an encrypted application message. Safe no-op before the handshake. */
  send: (msg: ServerMsg) => void
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff'
}

/** File access is fenced to the connector stores (no Claude fallback). */
function underKnownRoot(file: string): boolean {
  return isKnownSessionPath(file)
}

export function startBridge(opts: BridgeOptions): BridgeHandle {
  const conns = new Set<Conn>()
  let counter = 0

  const staticRoot = resolve(opts.staticDir)

  async function serveStatic(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let pathname = '/'
    try {
      pathname = decodeURIComponent(new URL(req.url || '/', 'http://x').pathname)
    } catch {
      /* keep default */
    }
    if (pathname === '/' || pathname === '') pathname = '/index.html'
    const full = normalize(join(staticRoot, pathname))
    if (!full.startsWith(staticRoot)) {
      res.writeHead(403)
      res.end('forbidden')
      return
    }
    try {
      const data = await readFile(full)
      res.writeHead(200, { 'Content-Type': MIME[extname(full)] || 'application/octet-stream' })
      res.end(data)
    } catch {
      // SPA fallback: serve index.html so client-side routing / #fragment works
      try {
        const idx = await readFile(join(staticRoot, 'index.html'))
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end(idx)
      } catch {
        res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end('<h1>Cogpit mobile</h1><p>The mobile app is not built. Run: pnpm mobile:build</p>')
      }
    }
  }

  const httpServer: Server = createServer((req, res) => {
    void serveStatic(req, res)
  })

  const wss = new WebSocketServer({ noServer: true })

  httpServer.on('upgrade', (req, socket, head) => {
    let pathname = '/'
    try {
      pathname = new URL(req.url || '/', 'http://x').pathname
    } catch {
      /* default */
    }
    if (pathname === '/ws') {
      const ip = (req.socket.remoteAddress || '').replace(/^::ffff:/, '') || 'LAN'
      wss.handleUpgrade(req, socket, head, (ws) => onConnection(ws, ip))
    } else {
      socket.destroy()
    }
  })

  function reportClients(): void {
    opts.onClientsChange?.(conns.size)
  }

  function unsubscribe(conn: Conn): void {
    if (conn.watchedFile && conn.watchListener) {
      unwatchFile(conn.watchedFile, conn.watchListener)
    }
    conn.watchedFile = null
    conn.watchListener = null
  }

  async function subscribe(conn: Conn, file: string): Promise<void> {
    unsubscribe(conn)
    if (!underKnownRoot(file)) {
      conn.send({ t: 'error', message: 'file outside the session stores' })
      return
    }
    // Transcript reading goes through the owning adapter — a managed Ollama
    // store streams its reply through the same watch + append mechanism, since
    // the engine flushes the growing answer into the file.
    const msgs = await readTranscriptFor(file)
    conn.sentCount = msgs.length
    conn.watchedFile = file
    conn.send({ t: 'transcript', file, messages: msgs })
    // A managed Ollama reply STREAMS into the store: the message count stays
    // put while the LAST message's text grows — count-based appends would miss
    // it. Track the tail length and resend the whole (small) transcript then.
    let tailLen = msgs.length > 0 ? msgs[msgs.length - 1].text.length : 0
    const listener = (): void => {
      void (async () => {
        try {
          const next = await readTranscriptFor(file)
          const nextTail = next.length > 0 ? next[next.length - 1].text.length : 0
          if (next.length < conn.sentCount || (next.length === conn.sentCount && nextTail !== tailLen)) {
            conn.sentCount = next.length
            tailLen = nextTail
            conn.send({ t: 'transcript', file, messages: next })
            return
          }
          const fresh = next.slice(conn.sentCount)
          conn.sentCount = next.length
          tailLen = nextTail
          for (const m of fresh) conn.send({ t: 'append', file, message: m })
        } catch {
          /* transient read error during write — ignore */
        }
      })()
    }
    conn.watchListener = listener
    watchFile(file, { interval: 700 }, listener)
  }

  /** Drive a managed Ollama turn for this phone: busy/error over the channel,
   *  transcript content via the watched store file. */
  async function runOllamaFor(conn: Conn, args: { sessionId: string; filePath: string; text: string }): Promise<void> {
    conn.ollamaSessionId = args.sessionId
    try {
      await ollamaRun(args, {
        onBusy: (busy) => conn.send({ t: 'busy', busy }),
        onError: (text) => conn.send({ t: 'event', event: { kind: 'error', text } }),
        // The phone follows the store through subscribe(); nothing extra to push.
        onChanged: () => {}
      })
    } finally {
      conn.ollamaSessionId = null
    }
  }

  /** Drive a UNIVERSAL conversation turn for this phone — same contract, plus
   *  the failover proposal ('limit') when an engine is throttled. */
  async function runUniversalFor(
    conn: Conn,
    args: { sessionId: string; filePath: string; text: string; engine?: 'claude-code' | 'ollama'; retry?: boolean }
  ): Promise<void> {
    conn.ollamaSessionId = args.sessionId // reuse the same interrupt slot
    try {
      await universalRun(args, {
        onBusy: (busy) => conn.send({ t: 'busy', busy }),
        onError: (text) => conn.send({ t: 'event', event: { kind: 'error', text } }),
        onChanged: () => {},
        onLimit: (engine, next) => conn.send({ t: 'limit', engine, next }),
        // Claude-turn permissions reuse the chat permission flow of the phone.
        onPermission: (id, tool, input) => conn.send({ t: 'permission', id, tool, input })
      })
    } finally {
      conn.ollamaSessionId = null
    }
  }

  async function handle(conn: Conn, msg: ClientMsg): Promise<void> {
    switch (msg.t) {
      case 'scan': {
        // Same connector set as the desktop (enabled ones) — the phone sees
        // claude, antigravity, codex and managed ollama sessions alike.
        const disabled = new Set((await getSettings()).disabledConnectors)
        const r = await scanAll(enabledConnectors(disabled))
        conn.send({
          t: 'scan',
          data: { sessions: r.sessions, projects: r.projects, stats: r.stats, generatedAt: r.generatedAt }
        })
        return
      }
      case 'transcript': {
        if (!underKnownRoot(msg.file)) {
          conn.send({ t: 'error', message: 'file outside the session stores' })
          return
        }
        const messages = await readTranscriptFor(msg.file)
        conn.send({ t: 'transcript', file: msg.file, messages })
        return
      }
      case 'ollama-models': {
        try {
          const infos = await ollamaModelInfos()
          conn.send({
            t: 'ollama-models',
            models: infos.map((m) => m.name),
            infos: infos.map((m) => ({ name: m.name, paramSize: m.paramSize, family: m.family }))
          })
        } catch {
          conn.send({ t: 'ollama-models', models: [] })
        }
        return
      }
      case 'subscribe':
        await subscribe(conn, msg.file)
        return
      case 'unsubscribe':
        unsubscribe(conn)
        return
      case 'session-update': {
        // Same semantics as the desktop context menu: customisations live in
        // userData (never in the transcript). Clamp what the phone may touch —
        // including the id, so junk keys can't pile up in meta.json.
        // CONTRACT: the phone's `patch.title` becomes `customTitle` here; the
        // next scan folds it into `displayTitle` (see mobile updateSession).
        if (typeof msg.id !== 'string' || !msg.id || msg.id.length > 128) return
        const patch: SessionCustom = {}
        if ('title' in msg.patch) patch.customTitle = (msg.patch.title ?? '').trim().slice(0, 200) || null
        if (typeof msg.patch.pinned === 'boolean') patch.pinned = msg.patch.pinned
        if (typeof msg.patch.favorite === 'boolean') patch.favorite = msg.patch.favorite
        await setCustom(msg.id, patch)
        invalidateScanCache() // the refreshes below must see the change
        // Every surface refreshes: phones re-scan, the desktop re-lists.
        for (const c of conns) c.send({ t: 'sessions-changed' })
        for (const w of BrowserWindow.getAllWindows()) {
          if (!w.webContents.isDestroyed()) w.webContents.send('sessions:changed')
        }
        return
      }
      case 'search': {
        // contentSearch walks the whole in-memory index synchronously: enforce
        // the client-side minimum length server-side too, and cap the query.
        const q = typeof msg.query === 'string' ? msg.query : ''
        const ids = q.trim().length >= 2 && q.length <= 256 ? contentSearch(q) : []
        conn.send({ t: 'search', query: msg.query, ids })
        return
      }
      case 'send': {
        // NEW managed conversation from the phone: create the store session,
        // hand its identity back ('started' → the phone subscribes), then run.
        if (msg.connector === 'ollama' && !msg.sessionId) {
          if (!msg.cwd || !msg.model) {
            conn.send({ t: 'event', event: { kind: 'error', text: 'Dossier et modèle requis.' } })
            return
          }
          const res = await ollamaNewChat(msg.cwd, msg.model)
          conn.send({ t: 'started', sessionId: res.sessionId, file: res.filePath, cwd: msg.cwd })
          void runOllamaFor(conn, { sessionId: res.sessionId, filePath: res.filePath, text: msg.text })
          return
        }
        // Existing managed conversation (routed by the file's owning store).
        if (msg.file && msg.sessionId && adapterForPath(msg.file).id === 'ollama') {
          void runOllamaFor(conn, { sessionId: msg.sessionId, filePath: msg.file, text: msg.text })
          return
        }
        if (msg.file && msg.sessionId && adapterForPath(msg.file).id === 'cogpit-chat') {
          void runUniversalFor(conn, {
            sessionId: msg.sessionId,
            filePath: msg.file,
            text: msg.text,
            engine: msg.engineOverride,
            retry: msg.retry
          })
          return
        }
        if (opts.interaction) {
          opts.interaction.send({
            conn,
            file: msg.file,
            sessionId: msg.sessionId,
            cwd: msg.cwd,
            text: msg.text,
            attachments: msg.attachments,
            mode: msg.mode,
            model: msg.model
          })
        } else {
          conn.send({ t: 'error', message: 'interaction-unavailable' })
        }
        return
      }
      case 'permission':
        opts.interaction?.permission(conn, msg.id, msg.allow)
        // Universal claude turns share the desktop chat permission registry.
        chatPermission(msg.id, msg.allow)
        return
      case 'interrupt':
        opts.interaction?.interrupt(conn)
        if (conn.ollamaSessionId) {
          ollamaInterrupt(conn.ollamaSessionId)
          universalInterrupt(conn.ollamaSessionId)
        }
        return
    }
  }

  function onConnection(ws: WebSocket, ip: string): void {
    const conn: Conn = {
      id: ++counter,
      label: `mobile ${ip}`,
      ws,
      channel: null,
      watchedFile: null,
      watchListener: null,
      sentCount: 0,
      send: (msg: ServerMsg) => {
        if (conn.channel && ws.readyState === ws.OPEN) {
          try {
            ws.send(Buffer.from(conn.channel.seal(msg)))
          } catch {
            /* closed mid-send */
          }
        }
      }
    }
    conns.add(conn)
    reportClients()
    logger.info('mobile', 'ws connect', { id: conn.id, clients: conns.size })

    ws.on('message', (data: Buffer) => {
      const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
      // Handshake: first frame is the initiator's ephemeral public key (32 bytes).
      if (!conn.channel) {
        if (bytes.length !== 32) {
          ws.close()
          return
        }
        try {
          const { fPub, channel } = responder(opts.identity.priv, bytes.slice(), opts.identity.psk)
          conn.channel = channel
          ws.send(Buffer.from(fPub))
          conn.send({ t: 'hello', host: opts.hostName, adapter: claudeCodeAdapter.label, interactive: !!opts.interaction })
          conn.send({ t: 'live', sessionIds: liveDockSessions() })
        } catch (e) {
          logger.warn('mobile', 'handshake failed', { id: conn.id, err: String(e) })
          ws.close()
        }
        return
      }
      // Encrypted application frame. A decryption failure == wrong PSK/key → drop.
      let msg: ClientMsg
      try {
        msg = conn.channel.open<ClientMsg>(bytes.slice())
      } catch {
        logger.warn('mobile', 'decrypt failed → close', { id: conn.id })
        ws.close()
        return
      }
      void handle(conn, msg)
    })

    ws.on('close', () => {
      unsubscribe(conn)
      opts.interaction?.close(conn)
      conns.delete(conn)
      reportClients()
      logger.info('mobile', 'ws close', { id: conn.id, clients: conns.size })
    })
    ws.on('error', () => {
      /* 'close' will follow */
    })
  }

  httpServer.listen(opts.port, '0.0.0.0')

  return {
    port: opts.port,
    broadcast: (msg: ServerMsg) => {
      for (const c of conns) c.send(msg)
    },
    clients: () => conns.size,
    close: () =>
      new Promise<void>((done) => {
        for (const c of conns) {
          unsubscribe(c)
          try {
            c.ws.close()
          } catch {
            /* ignore */
          }
        }
        conns.clear()
        wss.close()
        httpServer.close(() => done())
      })
  }
}
