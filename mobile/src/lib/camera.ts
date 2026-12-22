/**
 * Take a photo with the device camera, via `@capacitor/camera` (native only).
 * In a WebView an `<input capture>` usually opens the file picker, not the
 * camera — the plugin fires the real camera intent. Web/desktop callers keep
 * the `<input capture>` fallback: the plugin's web shim needs @ionic/pwa-elements,
 * which we don't ship.
 */
import { Capacitor } from '@capacitor/core'
import { Camera, CameraResultType, CameraSource } from '@capacitor/camera'

export interface CapturedPhoto {
  name: string
  mime: string
  dataB64: string
}

export async function capturePhoto(): Promise<CapturedPhoto | null> {
  if (!Capacitor.isNativePlatform()) return null
  try {
    const shot = await Camera.getPhoto({
      source: CameraSource.Camera,
      resultType: CameraResultType.Base64,
      quality: 85,
      correctOrientation: true,
      saveToGallery: false
    })
    if (!shot.base64String) return null
    const ext = shot.format || 'jpeg'
    return { name: `photo-${Date.now()}.${ext}`, mime: `image/${ext}`, dataB64: shot.base64String }
  } catch {
    // Cancelled or permission denied — the composer simply stays as-is.
    return null
  }
}
