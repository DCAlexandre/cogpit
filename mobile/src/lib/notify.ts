/**
 * Local "turn finished" notification — fired when a reply completes while the
 * app sits in the background (the WS must still be alive, so this is
 * best-effort: Android doze can freeze the socket on long turns). Permission is
 * requested lazily on first use; every failure is swallowed.
 */
import { Capacitor } from '@capacitor/core'

export async function notifyIfBackground(title: string, body: string): Promise<void> {
  if (!Capacitor.isNativePlatform()) return
  try {
    const { App } = await import('@capacitor/app')
    const state = await App.getState()
    if (state.isActive) return
    const { LocalNotifications } = await import('@capacitor/local-notifications')
    let perm = await LocalNotifications.checkPermissions()
    if (perm.display !== 'granted') {
      perm = await LocalNotifications.requestPermissions()
      if (perm.display !== 'granted') return
    }
    await LocalNotifications.schedule({
      notifications: [{ id: Date.now() % 2147483647, title, body: body || title }]
    })
  } catch {
    /* best-effort */
  }
}
