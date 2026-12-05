/** The PC's long-lived mobile identity: a static X25519 keypair + a pairing
 *  secret (PSK), persisted in userData. Rotating it invalidates every paired
 *  phone (they must re-scan the QR).
 *
 *  At rest the secret is encrypted with Electron `safeStorage` (DPAPI on Windows,
 *  Keychain on macOS, libsecret on Linux) so another local user or malware can't
 *  read the static private key / PSK out of `mobile.json`. Existing plaintext
 *  (v1) files are migrated on first load; when OS encryption is unavailable we
 *  fall back to plaintext so the bridge keeps working. */
import { app, safeStorage } from 'electron'
import { join } from 'path'
import { readJson, writeJson } from '../lib/jsonFile'
import { generateKeyPair, newPsk, toHex, fromHex } from '../../shared/mobile/crypto'
import { logger } from '../lib/logger'

/** The secret material (hex-encoded). */
export interface MobileIdentity {
  staticPriv: string
  staticPub: string
  psk: string
}

/** On-disk shape: v1 = plaintext (legacy / no-encryption fallback), v2 = a
 *  base64 `safeStorage` ciphertext wrapping the JSON secret. */
interface StoredV1 extends MobileIdentity {
  version: 1
}
interface StoredV2 {
  version: 2
  enc: string
}

let cached: MobileIdentity | null = null

function identityPath(): string {
  return join(app.getPath('userData'), 'mobile.json')
}

function canEncrypt(): boolean {
  try {
    return safeStorage.isEncryptionAvailable()
  } catch {
    return false
  }
}

function isSecret(v: unknown): v is MobileIdentity {
  const o = v as Record<string, unknown> | null
  return !!o && typeof o.staticPriv === 'string' && typeof o.staticPub === 'string' && typeof o.psk === 'string'
}

function encode(secret: MobileIdentity): StoredV1 | StoredV2 {
  if (canEncrypt()) {
    const enc = safeStorage.encryptString(JSON.stringify(secret)).toString('base64')
    return { version: 2, enc }
  }
  logger.warn('mobile', 'safeStorage unavailable — storing mobile identity in plaintext')
  return { version: 1, ...secret }
}

async function persist(secret: MobileIdentity): Promise<void> {
  await writeJson(identityPath(), encode(secret))
}

async function fresh(): Promise<MobileIdentity> {
  const kp = generateKeyPair()
  cached = { staticPriv: toHex(kp.priv), staticPub: toHex(kp.pub), psk: toHex(newPsk()) }
  await persist(cached)
  return cached
}

export async function loadIdentity(): Promise<MobileIdentity> {
  if (cached) return cached
  const raw = await readJson<Record<string, unknown>>(identityPath(), {})

  // v2: encrypted blob.
  if (raw.version === 2 && typeof raw.enc === 'string') {
    if (!canEncrypt()) {
      logger.error('mobile', 'identity is encrypted but OS encryption is unavailable — regenerating (phones must re-pair)')
      return fresh()
    }
    try {
      const secret = JSON.parse(safeStorage.decryptString(Buffer.from(raw.enc, 'base64')))
      if (isSecret(secret)) {
        cached = { staticPriv: secret.staticPriv, staticPub: secret.staticPub, psk: secret.psk }
        return cached
      }
    } catch (e) {
      logger.error('mobile', 'identity decrypt failed — regenerating (phones must re-pair)', { err: String(e) })
      return fresh()
    }
  }

  // v1: legacy plaintext → adopt and migrate to encrypted at rest when possible.
  if (isSecret(raw)) {
    cached = { staticPriv: raw.staticPriv, staticPub: raw.staticPub, psk: raw.psk }
    if (canEncrypt()) {
      await persist(cached)
      logger.info('mobile', 'migrated mobile identity to encrypted storage (safeStorage)')
    }
    return cached
  }

  // Nothing stored yet.
  return fresh()
}

export async function rotateIdentity(): Promise<MobileIdentity> {
  cached = null
  return fresh()
}

export function identityBytes(id: MobileIdentity): { priv: Uint8Array; pub: Uint8Array; psk: Uint8Array } {
  return { priv: fromHex(id.staticPriv), pub: fromHex(id.staticPub), psk: fromHex(id.psk) }
}
