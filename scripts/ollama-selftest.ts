/**
 * Self-test for the Ollama managed adapter (src/main/adapters/ollama.ts).
 *
 * Run: `node scripts/ollama-selftest.ts`  (Node 23+ strips the TS types).
 * Exercises the Cogpit-owned store (create → parse → transcript) in a temp dir
 * via COGPIT_OLLAMA_STORE. The chat driver itself (streaming from an endpoint)
 * is covered by the Playwright e2e suite with a mock Ollama server. Bundles the
 * adapter with esbuild first (same reason as the other adapter selftests),
 * keeping `electron` external — the store helper falls back off-Electron.
 */
import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { createRequire } from 'module'
import type { SessionAdapter } from '../src/main/adapters/types.ts'

const require = createRequire(import.meta.url)
const bundleDir = mkdtempSync(join(tmpdir(), 'cogpit-ollama-bundle-'))
const bundlePath = join(bundleDir, 'ollama.cjs')
const esbuild = require('esbuild') as { buildSync(opts: object): void }
esbuild.buildSync({
  entryPoints: [join(import.meta.dirname, '..', 'src', 'main', 'adapters', 'ollama.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  external: ['electron'],
  outfile: bundlePath,
  logLevel: 'silent'
})
interface OllamaModule {
  ollamaAdapter: SessionAdapter
  ollamaSessionsDir(): string
  createOllamaSession(cwd: string, model: string): Promise<{ id: string; filePath: string }>
  readOllamaStore(filePath: string): Promise<{ messages: unknown[]; usage: { input: number; output: number } }>
  writeOllamaStore(filePath: string, data: unknown): Promise<void>
}
const store = mkdtempSync(join(tmpdir(), 'cogpit-ollama-store-'))
process.env.COGPIT_OLLAMA_STORE = store
const mod = require(bundlePath) as OllamaModule
const { ollamaAdapter } = mod

let failures = 0
function ok(cond: boolean, msg: string): void {
  if (cond) {
    console.log(`  ✓ ${msg}`)
  } else {
    failures++
    console.error(`  ✗ ${msg}`)
  }
}

async function main(): Promise<void> {
  console.log('store — create / layout')
  const { id, filePath } = await mod.createOllamaSession('C:\\work\\proj', 'qwen2.5:14b')
  ok(filePath.startsWith(mod.ollamaSessionsDir()), 'sessions live under <root>/sessions (scan-visible depth)')
  ok(ollamaAdapter.isSessionFile(`${id}.json`), 'uuid.json accepted')
  ok(!ollamaAdapter.isSessionFile('notes.json'), 'other json rejected')
  ok(ollamaAdapter.rootDir() === store, 'rootDir honours COGPIT_OLLAMA_STORE')
  ok(ollamaAdapter.available(), 'managed connector is always available')
  ok(ollamaAdapter.kind === 'managed', 'kind = managed')

  console.log('parse — empty then populated')
  const empty = await ollamaAdapter.parse(filePath, 'sessions')
  ok(empty.session.id === id, 'id from the store')
  ok(empty.session.cwd === 'C:\\work\\proj', 'cwd from the store')
  ok(empty.session.title === 'qwen2.5:14b' && empty.session.titleSource === 'none', 'empty chat titled by model')
  ok(empty.session.resumable === true, 'managed chats are resumable (as chat, not pty)')
  ok(empty.session.messageCount === 0 && empty.session.usage.totalTokens === 0, 'empty tallies')

  const data = await mod.readOllamaStore(filePath)
  data.messages.push(
    { role: 'user', content: 'Explique le fichier **main.ts**', timestamp: '2026-12-25T10:00:00.000Z' },
    { role: 'assistant', content: 'Bien sûr :\n\n```ts\nconst x = 1\n```', timestamp: '2026-12-25T10:00:05.000Z' }
  )
  data.usage.input = 120
  data.usage.output = 45
  await mod.writeOllamaStore(filePath, data)

  const { session, searchText } = await ollamaAdapter.parse(filePath, 'sessions')
  ok(session.firstPrompt === 'Explique le fichier **main.ts**', 'title/firstPrompt from the first user message')
  ok(session.messageCount === 2, 'messageCount = user + assistant')
  ok(session.usage.inputTokens === 120 && session.usage.outputTokens === 45, 'token tally from the store')
  ok(session.usage.costUsd === null, 'local models unpriced → cost —')
  ok(session.usage.models.includes('qwen2.5:14b'), 'model listed')
  ok(searchText.includes('main.ts'), 'search blob covers the thread')

  console.log('readTranscript — chat turns')
  const msgs = await ollamaAdapter.readTranscript(filePath)
  ok(msgs.length === 2, 'both turns present')
  ok(msgs[0].role === 'user' && msgs[1].role === 'assistant', 'roles preserved')
  ok(msgs[1].text.includes('```ts'), 'markdown intact for the renderer')

  console.log(failures === 0 ? '\nALL GREEN' : `\n${failures} FAILURE(S)`)
  process.exit(failures === 0 ? 0 : 1)
}
void main()
