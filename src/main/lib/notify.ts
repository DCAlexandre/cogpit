/**
 * Desktop "turn finished" notifications: raised when a session that was working
 * goes idle (answer done) or waiting (needs a permission), or when a managed
 * Ollama reply completes — but only while the Cogpit window isn't focused, and
 * only if the user kept the setting on. Clicking focuses the window.
 *
 * Main process has no renderer i18n: the two strings follow the language
 * setting directly ('auto' → the OS locale).
 */
import { app, BrowserWindow, Notification } from 'electron'
import { getSettings } from './meta'
import { sessionTitle } from './sessions'
import { logger } from './logger'

function texts(lang: string): { idle: string; waiting: string; done: string } {
  const fr = lang === 'fr' || (lang === 'auto' && app.getLocale().toLowerCase().startsWith('fr'))
  return fr
    ? { idle: 'a terminé', waiting: 'attend ta réponse', done: 'Réponse terminée' }
    : { idle: 'finished', waiting: 'is waiting for you', done: 'Reply finished' }
}

export async function notifyTurnDone(args: {
  sessionId: string
  kind: 'idle' | 'waiting' | 'ollama'
  focused: boolean
  /** Explicit title (managed chats); falls back to the last scan's title. */
  title?: string
}): Promise<void> {
  try {
    if (args.focused || !Notification.isSupported()) return
    const settings = await getSettings()
    if (!settings.notifyOnIdle) return
    const t = texts(settings.language)
    const name = args.title ?? sessionTitle(args.sessionId) ?? args.sessionId.slice(0, 8)
    const body = args.kind === 'ollama' ? `${t.done} — ${name}` : `${name} ${args.kind === 'idle' ? t.idle : t.waiting}`
    const n = new Notification({ title: 'Cogpit', body, silent: false })
    n.on('click', () => {
      const win = BrowserWindow.getAllWindows()[0]
      if (win) {
        if (win.isMinimized()) win.restore()
        win.show()
        win.focus()
      }
    })
    n.show()
  } catch (e) {
    logger.warn('notify', 'notification failed', { err: String(e) })
  }
}
