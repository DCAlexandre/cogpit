/**
 * Self-test for the universal project AI profile (src/main/lib/projectProfile.ts).
 *
 * Run: `node scripts/profile-selftest.ts` (Node 23+ strips the TS types).
 * Exercises the managed-block helpers and the on-disk materialization in a temp
 * project dir, plus the Ollama system-message builder (store redirected via
 * COGPIT_PROFILE_STORE). Bundles the lib with esbuild, `electron` external —
 * the store path falls back off-Electron.
 */
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { createRequire } from 'module'
import type { ProjectProfile } from '../src/shared/types.ts'

const require = createRequire(import.meta.url)
const bundleDir = mkdtempSync(join(tmpdir(), 'cogpit-profile-bundle-'))
const bundlePath = join(bundleDir, 'profile.cjs')
const esbuild = require('esbuild') as { buildSync(opts: object): void }
esbuild.buildSync({
  entryPoints: [join(import.meta.dirname, '..', 'src', 'main', 'lib', 'projectProfile.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  external: ['electron'],
  outfile: bundlePath,
  logLevel: 'silent'
})

interface ProfileModule {
  renderBlock(p: ProjectProfile): string
  upsertManagedBlock(existing: string | null, block: string): string
  removeManagedBlock(existing: string): string | null
  materializeProfile(cwd: string, p: ProjectProfile): Promise<{ written: string[]; removed: string[] }>
  setProfile(cwd: string, p: ProjectProfile): Promise<{ written: string[]; removed: string[] }>
  getProfile(cwd: string): Promise<ProjectProfile | null>
  buildProfileSystem(cwd: string): Promise<string | null>
}
const mod = require(bundlePath) as ProfileModule

let failures = 0
function ok(cond: boolean, label: string): void {
  console.log(`  ${cond ? '✓' : '✗'} ${label}`)
  if (!cond) failures++
}

const profile = (over: Partial<ProjectProfile> = {}): ProjectProfile => ({
  instructions: 'Answer in French.\nRun pnpm typecheck before shipping.',
  contextFiles: ['docs/context.md'],
  targets: { agents: true, claude: true, gemini: false },
  defaultConnector: null,
  defaultModel: null,
  updatedAt: new Date().toISOString(),
  ...over
})

void (async () => {
  console.log('managed block — render/upsert/remove')
  const block = mod.renderBlock(profile())
  ok(block.startsWith('<!-- cogpit:begin'), 'block opens with the begin marker')
  ok(block.endsWith('<!-- cogpit:end -->'), 'block closes with the end marker')
  ok(block.includes('@docs/context.md'), 'context files referenced as @paths')

  const fresh = mod.upsertManagedBlock(null, block)
  ok(fresh.trim() === block, 'no file → block alone')
  const withManual = mod.upsertManagedBlock('# My notes\nhand-written\n', block)
  ok(withManual.startsWith('<!-- cogpit:begin'), 'block inserted at the TOP')
  ok(withManual.includes('# My notes'), 'hand-written content preserved')
  const updatedBlock = mod.renderBlock(profile({ instructions: 'CHANGED' }))
  const updated = mod.upsertManagedBlock(withManual, updatedBlock)
  ok(updated.includes('CHANGED') && !updated.includes('Answer in French'), 'existing block replaced in place')
  ok(updated.includes('# My notes'), 'manual content survives updates')
  ok((updated.match(/cogpit:begin/g) ?? []).length === 1, 'exactly one managed block after update')
  const cleaned = mod.removeManagedBlock(updated)
  ok(cleaned !== null && cleaned.includes('# My notes') && !cleaned.includes('cogpit:begin'), 'removal keeps manual content only')
  ok(mod.removeManagedBlock(fresh) === null, 'removal of a block-only file → null (delete)')

  console.log('materialize — temp project dir')
  const cwd = mkdtempSync(join(tmpdir(), 'cogpit-profile-proj-'))
  writeFileSync(join(cwd, 'CLAUDE.md'), '# Existing guidance\nkeep me\n', 'utf8')
  const p = profile()
  const res1 = await mod.materializeProfile(cwd, p)
  ok(res1.written.includes('AGENTS.md') && res1.written.includes('CLAUDE.md'), 'enabled targets written')
  ok(!existsSync(join(cwd, 'GEMINI.md')), 'disabled target untouched')
  const claudeMd = readFileSync(join(cwd, 'CLAUDE.md'), 'utf8')
  ok(claudeMd.includes('keep me') && claudeMd.startsWith('<!-- cogpit:begin'), 'CLAUDE.md: block on top, manual kept')
  const res2 = await mod.materializeProfile(cwd, p)
  ok(res2.written.length === 0, 'idempotent — unchanged profile writes nothing')

  const off = profile({ targets: { agents: false, claude: false, gemini: false } })
  const res3 = await mod.materializeProfile(cwd, off)
  ok(res3.removed.includes('AGENTS.md') && res3.removed.includes('CLAUDE.md'), 'disabling targets removes the blocks')
  ok(!existsSync(join(cwd, 'AGENTS.md')), 'block-only AGENTS.md deleted entirely')
  ok(readFileSync(join(cwd, 'CLAUDE.md'), 'utf8').includes('keep me'), 'CLAUDE.md kept (manual content remains)')

  console.log('store + ollama system builder')
  process.env.COGPIT_PROFILE_STORE = join(mkdtempSync(join(tmpdir(), 'cogpit-profile-store-')), 'profiles.json')
  writeFileSync(join(cwd, 'notes.md'), 'ctx-file-content-ollama', 'utf8')
  await mod.setProfile(cwd, profile({ contextFiles: ['notes.md'] }))
  const got = await mod.getProfile(cwd)
  ok(got !== null && got.instructions.includes('Answer in French'), 'profile persisted and read back')
  const sys = await mod.buildProfileSystem(cwd)
  ok(!!sys && sys.includes('Answer in French'), 'system message carries the instructions')
  ok(!!sys && sys.includes('ctx-file-content-ollama'), 'system message inlines context files')
  const escape = await mod.setProfile(cwd, profile({ contextFiles: ['../outside.md'] }))
  void escape
  const sys2 = await mod.buildProfileSystem(cwd)
  ok(!!sys2 && !sys2.includes('outside'), 'relative .. escapes are never followed')
  ok((await mod.getProfile('C:/nowhere/else')) === null, 'unknown cwd → null profile')

  console.log(failures === 0 ? '\nALL GREEN' : `\n${failures} FAILURE(S)`)
  process.exit(failures === 0 ? 0 : 1)
})()
