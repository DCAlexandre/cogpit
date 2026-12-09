/** Mobile bridge controller: start/stop the server, build the pairing QR, and
 *  expose status to the renderer. Pairing identity lives in userData. */
import { app, shell } from 'electron'
import { hostname } from 'os'
import { join } from 'path'
import { writeFile, mkdir } from 'fs/promises'
import QRCode from 'qrcode'
import { startBridge, type BridgeHandle } from './server'
import { loadIdentity, identityBytes, rotateIdentity } from './identity'
import { lanAddresses } from './lan'
import { buildPairingFragment } from '../../shared/mobile/pairing'
import { buildWgSetup, pairingUrlOverWg, type WgOptions } from './wireguard'
import { createInteraction } from './interaction'
import type { ServerMsg } from '../../shared/mobile/messages'
import { logger } from '../lib/logger'

export interface MobileStatus {
  running: boolean
  port: number | null
  urls: string[]
  qrDataUrl: string | null
  clients: number
  interactive: boolean
}

const DEFAULT_PORT = 8790

let handle: BridgeHandle | null = null
let clientCount = 0
let lastUrls: string[] = []
let lastQr: string | null = null
let lastInteractive = false

function mobileDistDir(): string {
  // dev: app.getAppPath() === repo root; packaged: resources/app (dist shipped alongside)
  return join(app.getAppPath(), 'mobile', 'dist')
}

export async function enableMobile(port = DEFAULT_PORT): Promise<MobileStatus> {
  if (handle) return mobileStatus()
  const identity = identityBytes(await loadIdentity())
  const interaction = await createInteraction()
  lastInteractive = !!interaction
  handle = startBridge({
    port,
    staticDir: mobileDistDir(),
    identity,
    hostName: hostname(),
    onClientsChange: (n) => {
      clientCount = n
    },
    interaction: interaction ?? undefined
  })
  const fragment = buildPairingFragment(identity.pub, identity.psk)
  const ips = lanAddresses()
  lastUrls = (ips.length ? ips : ['localhost']).map((ip) => `http://${ip}:${port}/#${fragment}`)
  try {
    lastQr = await QRCode.toDataURL(lastUrls[0], { margin: 1, width: 320 })
  } catch {
    lastQr = null
  }
  logger.info('mobile', 'enabled', { port, urls: lastUrls.length, interactive: lastInteractive })
  return mobileStatus()
}

export async function disableMobile(): Promise<void> {
  if (!handle) return
  await handle.close()
  handle = null
  clientCount = 0
  logger.info('mobile', 'disabled')
}

export function mobileStatus(): MobileStatus {
  return {
    running: !!handle,
    port: handle?.port ?? null,
    urls: handle ? lastUrls : [],
    qrDataUrl: handle ? lastQr : null,
    clients: clientCount,
    interactive: lastInteractive
  }
}

/** Fan a message out to every connected phone (used for live sessions-changed). */
export function mobileBroadcast(msg: ServerMsg): void {
  handle?.broadcast(msg)
}

/** Forget the pairing identity and restart if running (phones must re-pair). */
export async function rotateMobileIdentity(): Promise<MobileStatus> {
  const wasRunning = !!handle
  const port = handle?.port ?? DEFAULT_PORT
  await disableMobile()
  await rotateIdentity()
  if (wasRunning) return enableMobile(port)
  return mobileStatus()
}

export interface WireguardResult {
  endpointHost: string
  listenPort: number
  pcIp: string
  phoneIp: string
  cogpitPort: number
  /** WireGuard config for the PC (import into the WireGuard desktop app). */
  pcConfig: string
  /** WireGuard config for the phone (import into the WireGuard mobile app). */
  phoneConfig: string
  /** data: URL — QR of the phone config, scanned by the WireGuard mobile app. */
  phoneConfigQr: string
  /** Cogpit pairing URL over the tunnel (dials the PC's WireGuard IP). */
  pairingUrl: string
  /** data: URL — QR of the pairing URL, scanned in Cogpit once the tunnel is up. */
  pairingQr: string
}

/** Build a peer-to-peer WireGuard tunnel (keys + both configs + QR codes) plus
 *  the Cogpit pairing URL that works over it. No account, no server. */
export async function generateWireguard(opts: WgOptions): Promise<WireguardResult> {
  const setup = buildWgSetup(opts)
  const id = identityBytes(await loadIdentity())
  const fragment = buildPairingFragment(id.pub, id.psk)
  const cogpitPort = handle?.port ?? DEFAULT_PORT
  const pairingUrl = pairingUrlOverWg(setup, cogpitPort, fragment)
  const [phoneConfigQr, pairingQr] = await Promise.all([
    QRCode.toDataURL(setup.phoneConfig, { margin: 1, width: 320 }),
    QRCode.toDataURL(pairingUrl, { margin: 1, width: 320 })
  ])
  logger.info('mobile', 'wireguard setup generated', { endpoint: setup.endpointHost, port: setup.listenPort })
  return {
    endpointHost: setup.endpointHost,
    listenPort: setup.listenPort,
    pcIp: setup.pcIp,
    phoneIp: setup.phoneIp,
    cogpitPort,
    pcConfig: setup.pcConfig,
    phoneConfig: setup.phoneConfig,
    phoneConfigQr,
    pairingUrl,
    pairingQr
  }
}

/** Save the PC WireGuard config to userData and reveal it (to import into the
 *  WireGuard desktop app). Returns the written path. */
export async function saveWireguardPcConfig(configText: string): Promise<string> {
  const dir = join(app.getPath('userData'), 'wireguard')
  await mkdir(dir, { recursive: true })
  const path = join(dir, 'cogpit-pc.conf')
  await writeFile(path, configText, 'utf8')
  try {
    shell.showItemInFolder(path)
  } catch {
    /* headless */
  }
  return path
}
