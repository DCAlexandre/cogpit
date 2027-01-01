/**
 * Self-test for the Gemini / Antigravity adapter (src/main/adapters/gemini.ts).
 *
 * Run: `node scripts/gemini-selftest.ts`  (Node 23+ strips the TS types).
 * Builds a fixture `~/.gemini/antigravity-cli`-shaped tree in the OS temp dir
 * and points the adapter at it via COGPIT_GEMINI_ROOT — no Electron deps.
 * Fixture lines mirror a real 0.74.1 store (anonymised).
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

// ---- fixture tree: <cliDir>/brain/<convId>/.system_generated/logs/transcript.jsonl
const cliDir = mkdtempSync(join(tmpdir(), 'cogpit-antigravity-'))
const brain = join(cliDir, 'brain')
process.env.COGPIT_GEMINI_ROOT = brain
const CONV = '1e4a9cb3-8248-4d2b-a9ad-8d8aea3afe89'
const logs = join(brain, CONV, '.system_generated', 'logs')
mkdirSync(logs, { recursive: true })

const userContent =
  '<USER_REQUEST>\nAjoute le serveur MCP comete au config\n</USER_REQUEST>\n' +
  '<ADDITIONAL_METADATA>\nThe current local time is: 2026-12-24T15:09:32+01:00.\n</ADDITIONAL_METADATA>'

const lines = [
  { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: '2026-12-24T14:09:32Z', content: userContent },
  {
    step_index: 1,
    source: 'MODEL',
    type: 'PLANNER_RESPONSE',
    status: 'DONE',
    created_at: '2026-12-24T14:09:35Z',
    model: 'gemini-helium-high',
    input_tokens: 11520,
    cache_read_tokens: 2000,
    output_tokens: 339,
    tool_calls: [{ name: 'read_file', args: { Path: 'x' } }, { name: 'run_command', args: { CommandLine: 'y' } }]
  },
  { step_index: 2, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: '2026-12-24T14:09:40Z', content: 'tool output dump — must not appear in chat' },
  { step_index: 3, source: 'SYSTEM', type: 'ERROR_MESSAGE', status: 'DONE', created_at: '2026-12-24T14:09:51Z', error: 'API error (attempt 1): HTTP 503', error_code: 503 },
  {
    step_index: 4,
    source: 'MODEL',
    type: 'PLANNER_RESPONSE',
    status: 'DONE',
    created_at: '2026-12-24T14:27:08Z',
    model: 'gemini-helium-high',
    input_tokens: 2437,
    cache_read_tokens: 15959,
    output_tokens: 333,
    content: 'Added the `comete` stdio MCP server to **mcp_config.json**.'
  }
]
const transcriptFile = join(logs, 'transcript.jsonl')
writeFileSync(transcriptFile, lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
// Noise that must NOT be scanned as a session.
writeFileSync(join(logs, 'transcript_full.jsonl'), '{}\n')
// conversationId → workspace (how the adapter recovers the real cwd).
writeFileSync(
  join(cliDir, 'history.jsonl'),
  JSON.stringify({ display: 'Ajoute le serveur…', timestamp: 1798121372364, workspace: 'A:\\_tmp', conversationId: CONV }) + '\n'
)

async function main(): Promise<void> {
  // Default scenario: the Antigravity CLI (agy) is installed. `COGPIT_BIN_*`
  // is read on every binOnPath call (before its cache), so tests flip it live.
  process.env.COGPIT_BIN_AGY = '1'
  process.env.COGPIT_BIN_GEMINI = '0'

  console.log('isSessionFile — name filter')
  ok(geminiAdapter.isSessionFile('transcript.jsonl'), 'transcript.jsonl accepted')
  ok(!geminiAdapter.isSessionFile('transcript_full.jsonl'), 'transcript_full.jsonl rejected')
  ok(!geminiAdapter.isSessionFile('logs.json'), 'logs.json rejected')

  console.log('availability & root')
  ok(geminiAdapter.available(), 'available() true when brain/ exists')
  ok(geminiAdapter.rootDir() === brain, 'rootDir() honours COGPIT_GEMINI_ROOT')

  console.log('parse — transcript → ParsedSession')
  const { session, searchText } = await geminiAdapter.parse(transcriptFile, CONV)
  ok(session.id === CONV, 'id = conversation dir name')
  ok(session.cwd === 'A:\\_tmp', 'cwd recovered from history.jsonl')
  ok(session.projectName === '_tmp', 'project named from the recovered cwd')
  ok(session.firstPrompt === 'Ajoute le serveur MCP comete au config', 'firstPrompt unwrapped from <USER_REQUEST>')
  ok(session.titleSource === 'firstMessage', 'title from first message')
  ok(session.messageCount === 3, 'messageCount = 1 user + 2 planner (GENERIC/errors skipped)')
  ok(session.createdAt === '2026-12-24T14:09:32Z', 'createdAt = first step')
  ok(session.updatedAt === '2026-12-24T14:27:08Z', 'updatedAt = last step')
  ok(session.resumable === true, 'resumable with agy on PATH (--conversation reopens by id)')
  ok(searchText.includes('mcp comete') && searchText.includes('stdio mcp server'), 'search covers prompt + prose')

  console.log('usage — planner token counters, vendor pricing')
  ok(session.usage.inputTokens === 13957, 'input tokens summed')
  ok(session.usage.outputTokens === 672, 'output tokens summed')
  ok(session.usage.cacheReadTokens === 17959, 'cache reads summed')
  // helium is priced since the vendor-pricing pass:
  // (13957*$1.50 + 672*$7.50 + 17959*$0.075)/1M — reads 0.05x, writes free
  ok(
    session.usage.costUsd !== null && Math.abs(session.usage.costUsd - 0.027322425) < 1e-6,
    'helium priced → cost ≈ $0.0273'
  )
  ok(session.usage.models.includes('gemini-helium-high'), 'model id retained')

  console.log('readTranscript — display-ready turns')
  const msgs = await geminiAdapter.readTranscript(transcriptFile)
  ok(msgs.length === 4, 'user + 2 assistant + 1 system error (GENERIC dropped)')
  ok(msgs[0].role === 'user' && msgs[0].text === 'Ajoute le serveur MCP comete au config', 'user turn unwrapped')
  ok(msgs[1].role === 'assistant' && msgs[1].tools.join(',') === 'read_file,run_command', 'tool calls → chips')
  ok(msgs[2].role === 'system' && msgs[2].text.includes('503'), 'transport error surfaces as system turn')
  ok(msgs[3].role === 'assistant' && msgs[3].text.includes('mcp_config.json'), 'final prose kept (markdown intact)')

  console.log('specs — agy era (Antigravity CLI on PATH)')
  const r = geminiAdapter.resumeSpec(session)
  ok(r.command === 'agy' && r.args.join(' ') === `--conversation ${CONV}`, 'resumeSpec = agy --conversation <id>')
  ok(r.cwd === 'A:\\_tmp', 'resume runs in the recovered workspace')
  const n = geminiAdapter.newSessionSpec('C:/work/proj')
  ok(n.command === 'agy' && n.cwd === 'C:/work/proj', 'new session = bare agy in cwd')
  ok(geminiAdapter.canLaunch?.() === true, 'canLaunch true with agy')

  console.log('specs — legacy gemini fallback (pre-migration / Enterprise)')
  process.env.COGPIT_BIN_AGY = '0'
  process.env.COGPIT_BIN_GEMINI = '1'
  const { session: legacy } = await geminiAdapter.parse(transcriptFile, CONV)
  ok(legacy.resumable === false, 'not resumable without agy (gemini --resume misses this store)')
  const lr = geminiAdapter.resumeSpec(legacy)
  ok(lr.command === 'gemini' && lr.args.length === 0, 'resumeSpec honest fallback = fresh gemini (UI never offers it)')
  const ln = geminiAdapter.newSessionSpec('C:/work/proj')
  ok(ln.command === 'gemini' && ln.cwd === 'C:/work/proj', 'new session = bare gemini in cwd')
  ok(geminiAdapter.canLaunch?.() === true, 'canLaunch true with legacy gemini only')

  console.log('specs — no CLI installed')
  process.env.COGPIT_BIN_GEMINI = '0'
  ok(geminiAdapter.canLaunch?.() === false, 'canLaunch false with neither agy nor gemini')
  ok(geminiAdapter.available(), 'store still scanned (history preserved) even with no CLI')

  console.log(failures === 0 ? '\nALL GREEN' : `\n${failures} FAILURE(S)`)
  process.exit(failures === 0 ? 0 : 1)
}
void main()
