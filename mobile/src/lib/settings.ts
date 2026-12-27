/** Mobile appearance settings (palette / scale / language), persisted in
 *  localStorage and applied as data-* attributes on <html> — the same approach as
 *  the desktop. Kept independent of i18n to avoid an import cycle. */

export type Palette = 'amber' | 'pipboy' | 'rose'
export type Scale = 'sm' | 'md' | 'lg'
export type Language = 'auto' | 'fr' | 'en'
/** Tool-permission behaviour while driving a session — auto by default. */
export type ChatMode = 'auto' | 'manual'
/** Model picker in the composer; 'default' = the session's own model. */
export type ModelChoice = 'default' | 'opus' | 'sonnet' | 'haiku'

export interface MobileSettings {
  palette: Palette
  scale: Scale
  language: Language
  mode: ChatMode
  model: ModelChoice
  /** Local notification when a reply finishes while the app is backgrounded. */
  notifyDone: boolean
  /** Require biometric (or device-credential) unlock on launch and foreground. */
  biometricLock: boolean
}

const KEY = 'cogpit.settings.v1'
const DEFAULTS: MobileSettings = {
  palette: 'amber',
  scale: 'md',
  language: 'auto',
  mode: 'auto',
  model: 'default',
  notifyDone: true,
  biometricLock: false
}

const PALETTES: Palette[] = ['amber', 'pipboy', 'rose']
const SCALES: Scale[] = ['sm', 'md', 'lg']
const LANGS: Language[] = ['auto', 'fr', 'en']
const MODES: ChatMode[] = ['auto', 'manual']
const MODELS: ModelChoice[] = ['default', 'opus', 'sonnet', 'haiku']

export function loadSettings(): MobileSettings {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return { ...DEFAULTS }
    const s = JSON.parse(raw) ?? {}
    return {
      palette: PALETTES.includes(s.palette) ? s.palette : DEFAULTS.palette,
      scale: SCALES.includes(s.scale) ? s.scale : DEFAULTS.scale,
      language: LANGS.includes(s.language) ? s.language : DEFAULTS.language,
      mode: MODES.includes(s.mode) ? s.mode : DEFAULTS.mode,
      model: MODELS.includes(s.model) ? s.model : DEFAULTS.model,
      notifyDone: typeof s.notifyDone === 'boolean' ? s.notifyDone : DEFAULTS.notifyDone,
      biometricLock: typeof s.biometricLock === 'boolean' ? s.biometricLock : DEFAULTS.biometricLock
    }
  } catch {
    return { ...DEFAULTS }
  }
}

/** Map the composer's model picker to a concrete model id (null = default). */
export function modelId(choice: ModelChoice): string | null {
  switch (choice) {
    case 'opus':
      return 'claude-opus-4-8'
    case 'sonnet':
      return 'claude-sonnet-4-6'
    case 'haiku':
      return 'claude-haiku-4-5'
    default:
      return null
  }
}

export function saveSettings(s: MobileSettings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(s))
  } catch {
    /* storage unavailable */
  }
}

/** Apply palette + scale to <html> (language needs a reload, handled by the UI). */
export function applyAppearance(s: MobileSettings): void {
  const el = document.documentElement
  el.dataset.palette = s.palette
  el.dataset.scale = s.scale
}

export function savedLanguage(): Language {
  return loadSettings().language
}
