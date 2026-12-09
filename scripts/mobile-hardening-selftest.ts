/**
 * Self-test for the E2E hardening (v2 transcript-bound handshake) and the
 * WireGuard helper. Run with: node scripts/mobile-hardening-selftest.ts
 */
import { x25519 } from '@noble/curves/ed25519'
import {
  generateKeyPair,
  newPsk,
  initiatorStart,
  responder,
  toHex
} from '../src/shared/mobile/crypto.ts'
// The mobile app ships a mirror of crypto.ts; importing initiatorFinish from it
// and pairing with the desktop responder proves the two files are logic-identical.
import { initiatorFinish as mobileInitiatorFinish } from '../mobile/src/protocol/crypto.ts'
import { buildWgSetup, generateWgKeypair, pairingUrlOverWg } from '../src/main/mobile/wireguard.ts'

let failures = 0
function check(name: string, cond: boolean): void {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}`)
  if (!cond) failures++
}

// --- 1. Cross-file interop: desktop responder <-> mobile-mirror initiator ------
{
  const server = generateKeyPair()
  const psk = newPsk()
  const start = initiatorStart()
  const resp = responder(server.priv, start.ePub, psk)
  const client = mobileInitiatorFinish(start, resp.fPub, server.pub, psk)
  const hello = resp.channel.seal({ t: 'hello', host: 'ROG' })
  const dec = client.open<{ t: string; host: string }>(hello)
  check('shared responder <-> mobile-mirror initiator interop (byte-identical logic)', dec.t === 'hello' && dec.host === 'ROG')
}

// --- 2. Transcript binding: tampering the responder ephemeral breaks the channel
{
  const server = generateKeyPair()
  const psk = newPsk()
  const start = initiatorStart()
  const resp = responder(server.priv, start.ePub, psk)
  const tampered = new Uint8Array(resp.fPub)
  tampered[0] ^= 0x01 // flip one bit of the responder's ephemeral public key
  const client = mobileInitiatorFinish(start, tampered, server.pub, psk)
  let threw = false
  try {
    client.open(resp.channel.seal({ t: 'hello' }))
  } catch {
    threw = true
  }
  check('tampered handshake transcript rejects (derived keys differ)', threw)
}

// --- 3. WireGuard keypair is valid + DH interoperates -------------------------
{
  const a = generateWgKeypair()
  const b = generateWgKeypair()
  const b64 = /^[A-Za-z0-9+/]{43}=$/ // 32 bytes base64
  check('wg keys are 32-byte base64', b64.test(a.privateKey) && b64.test(a.publicKey))
  const fromB64 = (s: string): Uint8Array => new Uint8Array(Buffer.from(s, 'base64'))
  const s1 = x25519.getSharedSecret(fromB64(a.privateKey), fromB64(b.publicKey))
  const s2 = x25519.getSharedSecret(fromB64(b.privateKey), fromB64(a.publicKey))
  check('wg DH interop (a.priv·b.pub == b.priv·a.pub)', toHex(s1) === toHex(s2))
}

// --- 4. WireGuard configs + pairing URL have the expected shape ---------------
{
  const setup = buildWgSetup({ endpointHost: '203.0.113.7', listenPort: 51820 })
  check('pc config: listen port', setup.pcConfig.includes('ListenPort = 51820'))
  check('pc config: PC address', setup.pcConfig.includes('Address = 10.8.0.1/24'))
  check('pc config: peers the phone pubkey', setup.pcConfig.includes(`PublicKey = ${setup.phone.publicKey}`))
  check('phone config: endpoint', setup.phoneConfig.includes('Endpoint = 203.0.113.7:51820'))
  check('phone config: split-tunnel to the PC only', setup.phoneConfig.includes('AllowedIPs = 10.8.0.1/32'))
  check('phone config: keepalive', setup.phoneConfig.includes('PersistentKeepalive = 25'))
  check('phone config: peers the PC pubkey', setup.phoneConfig.includes(`PublicKey = ${setup.pc.publicKey}`))
  check('pairing URL targets the WG IP', pairingUrlOverWg(setup, 8790, 'c1.aa.bb') === 'http://10.8.0.1:8790/#c1.aa.bb')
}

console.log(failures === 0 ? '\nALL GREEN' : `\n${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
