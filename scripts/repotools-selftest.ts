/**
 * Self-test for the read-only repo tools (src/main/chat/repoTools.ts).
 *
 * Run: `node scripts/repotools-selftest.ts` (Node 23+ strips the TS types).
 * Exercises the sandbox rules (no `..`, no absolute paths), the caps and each
 * tool against a temp project tree. Bundled with esbuild (external electron —
 * the module itself is electron-free, kept for consistency with the others).
 */
import { mkdtempSync, mkdirSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { createRequire } from 'module'

const require = createRequire(import.meta.url)
const bundleDir = mkdtempSync(join(tmpdir(), 'cogpit-repotools-bundle-'))
const bundlePath = join(bundleDir, 'repoTools.cjs')
const esbuild = require('esbuild') as { buildSync(opts: object): void }
esbuild.buildSync({
  entryPoints: [join(import.meta.dirname, '..', 'src', 'main', 'chat', 'repoTools.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  external: ['electron'],
  outfile: bundlePath,
  logLevel: 'silent'
})

interface Mod {
  resolveSafe(cwd: string, p: unknown): string | null
  runRepoTool(cwd: string, name: string, args: Record<string, unknown>): Promise<string>
  REPO_TOOLS: { function: { name: string } }[]
}
const mod = require(bundlePath) as Mod

let failures = 0
function ok(cond: boolean, label: string): void {
  console.log(`  ${cond ? '✓' : '✗'} ${label}`)
  if (!cond) failures++
}

void (async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'cogpit-repotools-proj-'))
  mkdirSync(join(cwd, 'src'), { recursive: true })
  mkdirSync(join(cwd, 'node_modules', 'evil'), { recursive: true })
  writeFileSync(join(cwd, 'README.md'), '# Demo\nhello tools\n')
  writeFileSync(join(cwd, 'src', 'index.ts'), 'export const magicToken = 42\n')
  writeFileSync(join(cwd, 'node_modules', 'evil', 'nope.js'), 'ignored dir content\n')
  writeFileSync(join(cwd, 'big.txt'), 'x'.repeat(20000))

  console.log('declarations')
  ok(mod.REPO_TOOLS.map((t) => t.function.name).join(',') === 'list_files,read_file,grep', 'three tools declared')

  console.log('sandbox')
  ok(mod.resolveSafe(cwd, '../outside.txt') === null, '.. escape refused')
  ok(mod.resolveSafe(cwd, 'C:/Windows/system.ini') === null, 'absolute path refused')
  ok(mod.resolveSafe(cwd, 'src/index.ts') !== null, 'relative path accepted')
  const refused = await mod.runRepoTool(cwd, 'read_file', { path: '../../etc/passwd' })
  ok(/Refused/.test(refused), 'read_file refuses escapes')

  console.log('list_files')
  const list = await mod.runRepoTool(cwd, 'list_files', {})
  ok(list.includes('README.md') && list.includes('src/index.ts'), 'lists project files')
  ok(!list.includes('node_modules'), 'ignored dirs skipped')
  const filtered = await mod.runRepoTool(cwd, 'list_files', { filter: 'index' })
  ok(filtered.trim() === 'src/index.ts', 'filter narrows the list')

  console.log('read_file')
  const read = await mod.runRepoTool(cwd, 'read_file', { path: 'README.md' })
  ok(read.includes('hello tools'), 'reads content')
  const big = await mod.runRepoTool(cwd, 'read_file', { path: 'big.txt' })
  ok(big.includes('truncated') && big.length < 17000, 'big files truncated at the cap')
  ok(/Tool error|Not a file|Refused/.test(await mod.runRepoTool(cwd, 'read_file', { path: 'missing.txt' })), 'missing file → error string, never a throw')

  console.log('grep')
  const hits = await mod.runRepoTool(cwd, 'grep', { pattern: 'magicToken' })
  ok(/src\/index\.ts:1/.test(hits), 'grep returns path:line matches')
  ok((await mod.runRepoTool(cwd, 'grep', { pattern: '[' })).includes('Invalid regular expression'), 'bad regex → error string')
  const extHits = await mod.runRepoTool(cwd, 'grep', { pattern: 'hello', ext: 'md' })
  ok(extHits.includes('README.md') , 'ext filter keeps matching files')
  ok((await mod.runRepoTool(cwd, 'grep', { pattern: 'hello', ext: 'ts' })) === 'No matches.', 'ext filter excludes others')

  console.log('unknown tool')
  ok((await mod.runRepoTool(cwd, 'rm_rf', {})).includes('Unknown tool'), 'unknown tool named back to the model')

  console.log(failures === 0 ? '\nALL GREEN' : `\n${failures} FAILURE(S)`)
  process.exit(failures === 0 ? 0 : 1)
})()
