/**
 * Self-test for the routine scheduler's due logic (src/main/lib/routines.ts).
 *
 * Run: `node scripts/routines-selftest.ts` (Node 23+ strips the TS types).
 * `isDue` is pure — the scheduler itself is a 30 s setInterval over it, and the
 * run path is covered by the e2e (run-now against the mock endpoint).
 */
import { mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { createRequire } from 'module'
import type { Routine } from '../src/shared/types.ts'

const require = createRequire(import.meta.url)
const bundleDir = mkdtempSync(join(tmpdir(), 'cogpit-routines-bundle-'))
const bundlePath = join(bundleDir, 'routines.cjs')
// The scheduler's import chain (universal → notify) pulls `electron` at module
// top level — stub it so the PURE part under test (isDue) loads off-Electron.
const stubPath = join(bundleDir, 'electron-stub.cjs')
writeFileSync(
  stubPath,
  `module.exports = {
  app: { getPath: () => ${JSON.stringify(bundleDir)}, getLocale: () => 'en' },
  BrowserWindow: { getAllWindows: () => [] },
  Notification: class { static isSupported() { return false } on() {} show() {} }
}`
)
const esbuild = require('esbuild') as { buildSync(opts: object): void }
esbuild.buildSync({
  entryPoints: [join(import.meta.dirname, '..', 'src', 'main', 'lib', 'routines.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  alias: { electron: stubPath },
  outfile: bundlePath,
  logLevel: 'silent'
})
const mod = require(bundlePath) as { isDue(r: Routine, now: number): boolean }

let failures = 0
function ok(cond: boolean, label: string): void {
  console.log(`  ${cond ? '✓' : '✗'} ${label}`)
  if (!cond) failures++
}

const base = (over: Partial<Routine>): Routine => ({
  id: 'r1',
  name: 'test',
  cwd: 'C:/tmp',
  engine: 'ollama',
  model: null,
  prompt: 'go',
  schedule: { kind: 'interval', hours: 2 },
  enabled: true,
  createdAt: new Date('2026-12-28T08:00:00').toISOString(),
  lastRunAt: null,
  lastStatus: null,
  lastError: null,
  ...over
})

const at = (s: string): number => new Date(s).getTime()

console.log('interval schedule')
ok(!mod.isDue(base({}), at('2026-12-28T09:59:00')), 'not due before createdAt + N hours')
ok(mod.isDue(base({}), at('2026-12-28T10:00:00')), 'due at createdAt + N hours (never ran)')
ok(
  !mod.isDue(base({ lastRunAt: new Date('2026-12-28T10:00:00').toISOString() }), at('2026-12-28T11:59:00')),
  'not due before lastRun + N hours'
)
ok(
  mod.isDue(base({ lastRunAt: new Date('2026-12-28T10:00:00').toISOString() }), at('2026-12-28T12:00:00')),
  'due again at lastRun + N hours'
)
ok(!mod.isDue(base({ enabled: false }), at('2026-12-28T23:00:00')), 'disabled → never due')

console.log('daily schedule')
const daily = (over: Partial<Routine> = {}): Routine => base({ schedule: { kind: 'daily', time: '09:30' }, ...over })
ok(!mod.isDue(daily(), at('2026-12-28T09:29:00')), 'not due before the slot')
ok(mod.isDue(daily(), at('2026-12-28T09:31:00')), 'due after the slot (never ran)')
ok(
  !mod.isDue(daily({ lastRunAt: new Date('2026-12-28T09:32:00').toISOString() }), at('2026-12-28T18:00:00')),
  'already ran today → not due again'
)
ok(
  mod.isDue(daily({ lastRunAt: new Date('2026-12-28T09:32:00').toISOString() }), at('2026-12-29T09:31:00')),
  'due again the next day after the slot'
)
ok(
  mod.isDue(daily({ lastRunAt: new Date('2026-12-27T09:35:00').toISOString() }), at('2026-12-28T12:00:00')),
  'missed slot (PC off at 09:30) still runs later the same day'
)

console.log(failures === 0 ? '\nALL GREEN' : `\n${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
