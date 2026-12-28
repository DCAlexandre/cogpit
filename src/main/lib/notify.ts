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

function isFr(lang: string): boolean {
  return lang === 'fr' || (lang === 'auto' && app.getLocale().toLowerCase().startsWith('fr'))
}

function texts(lang: string): { idle: string; waiting: string; done: string } {
  return isFr(lang)
    ? { idle: 'a terminé', waiting: 'attend ta réponse', done: 'Réponse terminée' }
    : { idle: 'finished', waiting: 'is waiting for you', done: 'Reply finished' }
}

function show(body: string): void {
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
}

/** A scheduled routine finished (always notified — that's their point). */
export async function notifyRoutine(name: string, ok: boolean, error?: string | null): Promise<void> {
  try {
    if (!Notification.isSupported()) return
    const fr = isFr((await getSettings()).language)
    const body = ok
      ? fr
        ? `⏱ Routine « ${name} » terminée.`
        : `⏱ Routine "${name}" finished.`
      : fr
        ? `⏱ Routine « ${name} » en échec${error ? ` — ${error.slice(0, 80)}` : ''}.`
        : `⏱ Routine "${name}" failed${error ? ` — ${error.slice(0, 80)}` : ''}.`
    show(body)
  } catch (e) {
    logger.warn('notify', 'routine notification failed', { err: String(e) })
  }
}

/** Daily budget crossed (once per day, see costTracker). */
export async function notifyBudget(todayUsd: number, budgetUsd: number): Promise<void> {
  try {
    if (!Notification.isSupported()) return
    const fr = isFr((await getSettings()).language)
    show(
      fr
        ? `💸 Budget du jour dépassé : ~$${todayUsd.toFixed(2)} (seuil $${budgetUsd.toFixed(2)}).`
        : `💸 Daily budget crossed: ~$${todayUsd.toFixed(2)} (threshold $${budgetUsd.toFixed(2)}).`
    )
  } catch (e) {
    logger.warn('notify', 'budget notification failed', { err: String(e) })
  }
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
    show(body)
  } catch (e) {
    logger.warn('notify', 'notification failed', { err: String(e) })
  }
}
