/**
 * Self-test for the Codex CLI adapter (src/main/adapters/codex.ts).
 *
 * Run: `node scripts/codex-selftest.ts`  (Node 23+ strips the TS types).
 * Builds a fixture `~/.codex/sessions`-shaped tree in the OS temp dir and points
 * the adapter at it via COGPIT_CODEX_ROOT — fixture lines mirror a real 0.180.0
 * store (anonymised). Bundles the adapter with esbuild first (same reason as
 * gemini-selftest: runtime imports in src/ are extensionless).
 */
import { mkdtempSync, mkdirSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { createRequire } from 'module'
import type { SessionAdapter } from '../src/main/adapters/types.ts'

const require = createRequire(import.meta.url)
const bundleDir = mkdtempSync(join(tmpdir(), 'cogpit-codex-bundle-'))
const bundlePath = join(bundleDir, 'codex.cjs')
const esbuild = require('esbuild') as { buildSync(opts: object): void }
esbuild.buildSync({
  entryPoints: [join(import.meta.dirname, '..', 'src', 'main', 'adapters', 'codex.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile: bundlePath,
  logLevel: 'silent'
})
const { codexAdapter } = require(bundlePath) as { codexAdapter: SessionAdapter }

let failures = 0
function ok(cond: boolean, msg: string): void {
  if (cond) {
    console.log(`  ✓ ${msg}`)
  } else {
    failures++
    console.error(`  ✗ ${msg}`)
  }
}

// ---- fixture: <root>/2026/12/24/rollout-....jsonl -------------------------
const root = mkdtempSync(join(tmpdir(), 'cogpit-codex-'))
process.env.COGPIT_CODEX_ROOT = root
process.env.COGPIT_BIN_CODEX = '1' // pretend the CLI is installed
const day = join(root, '2026', '12', '24')
mkdirSync(day, { recursive: true })

const SID = '01a2a719-e6dc-7fa2-a3c6-2eb72dd82ef3'
const msg = (role: string, kind: string, text: string): object => ({
  type: 'response_item',
  payload: { type: 'message', role, content: [{ type: kind, text }] }
})
const lines: object[] = [
  {
    timestamp: '2026-12-24T09:10:23.000Z',
    type: 'session_meta',
    payload: {
      session_id: SID,
      id: SID,
      timestamp: '2026-12-24T09:10:22.000Z',
      cwd: 'A:\\',
      originator: 'codex-tui',
      cli_version: '0.180.0',
      model_provider: 'openai'
    }
  },
  { timestamp: '2026-12-24T09:10:23.100Z', type: 'turn_context', payload: { model: 'gpt-6.3-astra' } },
  { timestamp: '2026-12-24T09:10:23.200Z', ...msg('developer', 'input_text', 'You are Codex, an agent based on GPT-6…') },
  { timestamp: '2026-12-24T09:10:23.300Z', ...msg('user', 'input_text', '<environment_context>\n  <cwd>A:\\</cwd>\n</environment_context>') },
  { timestamp: '2026-12-24T09:10:23.400Z', ...msg('user', 'input_text', 'tu connais comète ?') },
  {
    timestamp: '2026-12-24T09:10:25.000Z',
    type: 'response_item',
    payload: { type: 'custom_tool_call', name: 'exec', input: '{}' }
  },
  { timestamp: '2026-12-24T09:10:28.000Z', ...msg('assistant', 'output_text', 'Oui, je connais **Comète**, le logiciel de gestion.') },
  {
    timestamp: '2026-12-24T09:10:29.000Z',
    type: 'event_msg',
    payload: {
      type: 'token_count',
      info: {
        total_token_usage: { input_tokens: 12722, cached_input_tokens: 10112, cache_write_input_tokens: 0, output_tokens: 164, reasoning_output_tokens: 0, total_tokens: 12886 }
      }
    }
  },
  { timestamp: '2026-12-24T09:12:00.000Z', ...msg('user', 'input_text', "d'où tu sors toutes ces infos ?") },
  { timestamp: '2026-12-24T09:12:10.000Z', ...msg('assistant', 'output_text', 'De mes données générales.') },
  {
    timestamp: '2026-12-24T09:12:11.000Z',
    type: 'event_msg',
    payload: {
      type: 'token_count',
      info: {
        total_token_usage: { input_tokens: 25623, cached_input_tokens: 22831, cache_write_input_tokens: 0, output_tokens: 249, reasoning_output_tokens: 0, total_tokens: 25872 }
      }
    }
  }
]
const file = join(day, `rollout-2026-12-24T09-10-22-${SID}.jsonl`)
writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n')

async function main(): Promise<void> {
  console.log('isSessionFile — name filter')
  ok(codexAdapter.isSessionFile(`rollout-2026-12-24T09-10-22-${SID}.jsonl`), 'rollout-*.jsonl accepted')
  ok(!codexAdapter.isSessionFile('history.jsonl'), 'other jsonl rejected')

  console.log('availability & root')
  ok(codexAdapter.available(), 'available() true when the store dir exists')
  ok(codexAdapter.rootDir() === root, 'rootDir() honours COGPIT_CODEX_ROOT')

  console.log('parse — rollout → ParsedSession')
  const { session, searchText } = await codexAdapter.parse(file, '2026')
  ok(session.id === SID, 'id from session_meta')
  ok(session.cwd === 'A:\\', 'cwd from session_meta')
  ok(session.projectName === 'A:\\', 'drive-root cwd falls back to the raw path')
  ok(session.firstPrompt === 'tu connais comète ?', 'environment_context noise skipped, real prompt kept')
  ok(session.messageCount === 4, '2 user + 2 assistant (developer/noise skipped)')
  ok(session.version === '0.180.0', 'cli_version captured')
  ok(session.createdAt === '2026-12-24T09:10:22.000Z', 'createdAt = meta timestamp')
  ok(session.updatedAt === '2026-12-24T09:12:11.000Z', 'updatedAt = last line timestamp')
  ok(session.resumable === true, 'resumable when the codex CLI is present')
  ok(searchText.includes('comète') && searchText.includes('données générales'), 'search covers both roles')

  console.log('usage — LAST cumulative token_count wins')
  ok(session.usage.inputTokens === 25623 - 22831, 'fresh input = input − cached')
  ok(session.usage.cacheReadTokens === 22831, 'cached input = cache reads')
  ok(session.usage.outputTokens === 249, 'output tokens')
  // astra is priced since the vendor-pricing pass: (2792*$8 + 22831*$0.40 + 249*$40)/1M
  ok(
    session.usage.costUsd !== null && Math.abs(session.usage.costUsd - 0.0414284) < 1e-6,
    'astra priced → cost ≈ $0.0414'
  )
  ok(session.usage.models.includes('gpt-6.3-astra'), 'model from turn_context')

  console.log('readTranscript — display-ready turns')
  const msgs = await codexAdapter.readTranscript(file)
  ok(msgs.length === 4, '2 user + 2 assistant turns')
  ok(msgs[0].role === 'user' && msgs[0].text === 'tu connais comète ?', 'noise filtered from chat too')
  ok(msgs[1].role === 'assistant' && msgs[1].tools.join(',') === 'exec', 'tool call coalesced onto the next answer')
  ok(msgs[3].role === 'assistant' && msgs[3].tools.length === 0, 'later answer has no stale chips')

  console.log('resumable — PATH detection override')
  process.env.COGPIT_BIN_CODEX = '0'
  const again = await codexAdapter.parse(file, '2026')
  ok(again.session.resumable === false, 'resumable false when the CLI is missing')
  process.env.COGPIT_BIN_CODEX = '1'

  console.log('specs')
  const r = codexAdapter.resumeSpec(session)
  ok(r.command === 'codex' && r.args.join(' ') === `resume ${SID}` && r.cwd === 'A:\\', 'resume via codex resume <id>')
  const n = codexAdapter.newSessionSpec('C:/work/proj')
  ok(n.command === 'codex' && n.args.length === 0, 'new session = bare codex in cwd')

  console.log(failures === 0 ? '\nALL GREEN' : `\n${failures} FAILURE(S)`)
  process.exit(failures === 0 ? 0 : 1)
}
void main()
