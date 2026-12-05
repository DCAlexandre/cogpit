/**
 * WireGuard helper: generate a peer-to-peer tunnel (NO account, NO server) so a
 * phone can reach this PC's Cogpit bridge from outside the LAN.
 *
 * We only generate the keys + configs + the pairing URL. The user imports the
 * phone config by QR into the official WireGuard app, and forwards the UDP port
 * on their router — the two steps we can't do for them. Keys are Curve25519,
 * base64-encoded exactly like `wg genkey` / `wg pubkey`.
 *
 * Pure and dependency-light (only @noble + Buffer) so it is unit-testable.
 */
import { x25519 } from '@noble/curves/ed25519'

export interface WgKeypair {
  /** base64, 32 bytes — WireGuard format */
  privateKey: string
  publicKey: string
}

export interface WgOptions {
  /** reachable PC address for the phone's Endpoint (public IP or DDNS host) */
  endpointHost: string
  /** UDP port WireGuard listens on / the phone dials (default 51820) */
  listenPort?: number
  /** /24 prefix for the tunnel subnet (default 10.8.0) */
  subnet?: string
}

export interface WgSetup {
  endpointHost: string
  listenPort: number
  pcIp: string
  phoneIp: string
  pc: WgKeypair
  phone: WgKeypair
  pcConfig: string
  phoneConfig: string
}

const DEFAULT_PORT = 51820
const DEFAULT_SUBNET = '10.8.0'

/** WireGuard clamps the private scalar; do it here so our base64 key matches
 *  what `wg genkey` would emit (the public key / DH is identical either way). */
function clamp(k: Uint8Array): Uint8Array {
  k[0] &= 248
  k[31] &= 127
  k[31] |= 64
  return k
}

export function generateWgKeypair(): WgKeypair {
  const priv = clamp(x25519.utils.randomPrivateKey())
  const pub = x25519.getPublicKey(priv)
  return {
    privateKey: Buffer.from(priv).toString('base64'),
    publicKey: Buffer.from(pub).toString('base64')
  }
}

type Core = Omit<WgSetup, 'pcConfig' | 'phoneConfig'>

function pcConfig(s: Core): string {
  return [
    '[Interface]',
    '# Cogpit — PC',
    `PrivateKey = ${s.pc.privateKey}`,
    `Address = ${s.pcIp}/24`,
    `ListenPort = ${s.listenPort}`,
    '',
    '[Peer]',
    '# phone',
    `PublicKey = ${s.phone.publicKey}`,
    `AllowedIPs = ${s.phoneIp}/32`,
    ''
  ].join('\n')
}

function phoneConfig(s: Core): string {
  return [
    '[Interface]',
    '# Cogpit — phone',
    `PrivateKey = ${s.phone.privateKey}`,
    `Address = ${s.phoneIp}/32`,
    '',
    '[Peer]',
    '# Cogpit PC',
    `PublicKey = ${s.pc.publicKey}`,
    `Endpoint = ${s.endpointHost}:${s.listenPort}`,
    // split tunnel: only Cogpit (the PC's WG IP) goes through WireGuard
    `AllowedIPs = ${s.pcIp}/32`,
    'PersistentKeepalive = 25',
    ''
  ].join('\n')
}

export function buildWgSetup(opts: WgOptions): WgSetup {
  const listenPort = opts.listenPort && opts.listenPort > 0 ? Math.floor(opts.listenPort) : DEFAULT_PORT
  const subnet = (opts.subnet || DEFAULT_SUBNET).replace(/\.+$/, '')
  const core: Core = {
    endpointHost: opts.endpointHost.trim() || '<ADRESSE-PUBLIQUE-OU-DDNS>',
    listenPort,
    pcIp: `${subnet}.1`,
    phoneIp: `${subnet}.2`,
    pc: generateWgKeypair(),
    phone: generateWgKeypair()
  }
  return { ...core, pcConfig: pcConfig(core), phoneConfig: phoneConfig(core) }
}

/** The Cogpit pairing URL to use OVER the tunnel (dial the PC's WireGuard IP). */
export function pairingUrlOverWg(setup: WgSetup, cogpitPort: number, fragment: string): string {
  return `http://${setup.pcIp}:${cogpitPort}/#${fragment}`
}
