/**
 * Biometric app lock (opt-in, Settings → Security). Thin wrapper over
 * @aparajita/capacitor-biometric-auth with the same lazy-import + swallow
 * pattern as the other native helpers: on the web build (or a device without
 * biometrics) everything degrades to "unavailable" and the lock stays off.
 */
import { Capacitor } from '@capacitor/core'

export async function biometricAvailable(): Promise<boolean> {
  if (!Capacitor.isNativePlatform()) return false
  try {
    const { BiometricAuth } = await import('@aparajita/capacitor-biometric-auth')
    const r = await BiometricAuth.checkBiometry()
    return r.isAvailable
  } catch {
    return false
  }
}

/** Prompt for biometrics (device PIN/pattern as fallback). True = unlocked. */
export async function biometricAuthenticate(reason: string): Promise<boolean> {
  try {
    const { BiometricAuth } = await import('@aparajita/capacitor-biometric-auth')
    await BiometricAuth.authenticate({ reason, allowDeviceCredential: true })
    return true
  } catch {
    return false
  }
}
