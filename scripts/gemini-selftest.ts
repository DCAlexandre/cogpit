/**
 * Self-test for the Gemini CLI adapter (src/main/adapters/gemini.ts).
 *
 * Run: `node scripts/gemini-selftest.ts`  (Node 23+ strips the TS types).
 * Builds a fixture `~/.gemini/tmp`-shaped tree in the OS temp dir and points the
 * adapter at it via COGPIT_GEMINI_ROOT — no Electron/runtime deps.
 *
 * The adapter has runtime imports (`../lib/pricing`) written extensionless, as
 * everywhere in src/ — Node's type stripping can't resolve those, so the script
 * first bundles the adapter to CJS with esbuild (already a dependency) and
 * requires the bundle.
 */
import { mkdtempSync, mkdirSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { createRequire } from 'module'
import type { SessionAdapter } from '../src/main/adapters/types.ts'

const require = createRequire(import.meta.url)
const bundleDir = mkdtempSync(join(tmpdir(), 'cogpit-gemini-bundle-'))
const bundlePath = join(bundleDir, 'gemini.cjs')
const esbuild = require('esbuild') as { buildSync(opts: object): void }
esbuild.buildSync({
  entryPoints: [join(import.meta.dirname, '..', 'src', 'main', 'adapters', 'gemini.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile: bundlePath,
  logLevel: 'silent'
})
const { geminiAdapter } = require(bundlePath) as { geminiAdapter: SessionAdapter }

let failures = 0
function ok(cond: boolean, msg: string): void {
  if (cond) {
    console.log(`  ✓ ${msg}`)
  } else {
    failures++
    console.error(`  ✗ ${msg}`)
  }
}

// ---- fixture tree: <root>/<hash>/chats/session-*.json + non-session noise ----
const root = mkdtempSync(join(tmpdir(), 'cogpit-gemini-'))
process.env.COGPIT_GEMINI_ROOT = root
const hash = 'ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12'
const chats = join(root, hash, 'chats')
mkdirSync(chats, { recursive: true })

const SESSION_ID = '7f1c2d3e-4a5b-6c7d-8e9f-0a1b2c3d4e5f'
const sessionFile = join(chats, 'session-2026-12-20T10-30-00-000Z-7f1c2d3e.json')
writeFileSync(
  sessionFile,
  JSON.stringify({
    sessionId: SESSION_ID,
    projectHash: hash,
    startTime: '2026-12-20T10:30:00.000Z',
    lastUpdated: '2026-12-20T11:00:00.000Z',
    messages: [
      { id: 'm1', type: 'user', content: 'Fix the login bug in auth.ts', timestamp: '2026-12-20T10:30:00.000Z' },
      {
        id: 'm2',
        type: 'gemini',
        content: 'Done — the token refresh was racing the logout handler.',
        model: 'gemini-2.5-pro',
        tokens: { input: 1200, output: 300, cached: 800, thoughts: 50, tool: 0, total: 2350 },
        timestamp: '2026-12-20T10:31:00.000Z'
      },
      { id: 'm3', type: 'info', content: 'model switched' }
    ]
  })
)
// Noise that must NOT be picked up as sessions.
writeFileSync(join(root, hash, 'logs.json'), '[]')
writeFileSync(join(root, hash, 'checkpoint-mytag.json'), '[]')

async function main(): Promise<void> {
  console.log('isSessionFile — name filter')
  ok(geminiAdapter.isSessionFile('session-2026-12-20T10-30-00-000Z-7f1c2d3e.json'), 'session-*.json accepted')
  ok(!geminiAdapter.isSessionFile('logs.json'), 'logs.json rejected')
  ok(!geminiAdapter.isSessionFile('checkpoint-mytag.json'), 'checkpoint-*.json rejected')
  ok(!geminiAdapter.isSessionFile('shell_history'), 'shell_history rejected')

  console.log('availability & root')
  ok(geminiAdapter.available(), 'available() true when the store dir exists')
  ok(geminiAdapter.rootDir() === root, 'rootDir() honours COGPIT_GEMINI_ROOT')

  console.log('parse — session file → ParsedSession')
  const { session, searchText } = await geminiAdapter.parse(sessionFile, hash)
  ok(session.id === SESSION_ID, 'id = sessionId from the file')
  ok(session.messageCount === 2, 'messageCount counts user+model, skips info')
  ok(session.firstPrompt === 'Fix the login bug in auth.ts', 'firstPrompt = first user message')
  ok(session.title === 'Fix the login bug in auth.ts' && session.titleSource === 'firstMessage', 'title from first message')
  ok(session.cwd === null, 'cwd unknown (hash not reversible) → null')
  ok(session.projectName === `Gemini · ${hash.slice(0, 8)}`, 'project labelled by short hash')
  ok(session.createdAt === '2026-12-20T10:30:00.000Z', 'createdAt = startTime')
  ok(session.updatedAt === '2026-12-20T11:00:00.000Z', 'updatedAt = lastUpdated')
  ok(session.isAgent === false, 'not an agent transcript')
  ok(searchText.includes('login bug') && searchText.includes('token refresh'), 'search blob covers both roles')

  console.log('usage — tokens tallied, cost unpriced')
  ok(session.usage.inputTokens === 1200, 'input tokens')
  ok(session.usage.outputTokens === 350, 'output tokens include thoughts')
  ok(session.usage.cacheReadTokens === 800, 'cached tokens = cache reads')
  ok(session.usage.totalTokens === 2350, 'total tokens')
  ok(session.usage.costUsd === null, 'gemini models unpriced → null cost (UI shows —)')
  ok(session.usage.models.includes('gemini-2.5-pro'), 'model id retained')

  console.log('resume / new session specs')
  const r = geminiAdapter.resumeSpec(session)
  ok(r.command === 'gemini' && r.args.join(' ') === `--resume ${SESSION_ID}`, 'resume via gemini --resume <id>')
  const n = geminiAdapter.newSessionSpec('C:/work/proj')
  ok(n.command === 'gemini' && n.args.length === 0 && n.cwd === 'C:/work/proj', 'new session = bare gemini in cwd')

  console.log(failures === 0 ? '\nALL GREEN' : `\n${failures} FAILURE(S)`)
  process.exit(failures === 0 ? 0 : 1)
}
void main()
