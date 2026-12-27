/**
 * Universal project AI profiles ("dossiers universels").
 *
 * One profile per project folder, stored in Cogpit's userData (NEVER in the
 * repo): universal instructions, default context files, preferred engine.
 * It reaches every engine through its native channel:
 *  - scanner CLIs read an instructions file in the folder — AGENTS.md is the
 *    emerging cross-tool standard (Codex, Gemini/Antigravity…), CLAUDE.md for
 *    Claude Code, GEMINI.md for older Gemini builds. Cogpit MATERIALIZES the
 *    profile into those files inside a managed marker block, preserving any
 *    hand-written content around it.
 *  - the managed Ollama engine reads no files: the profile is injected as a
 *    system message at request time (see buildProfileSystem + chat/ollama.ts).
 *
 * The context files are referenced as `@relative/path` lines — Claude Code
 * imports them natively, other CLIs read the instruction to open them.
 */
import { homedir } from 'os'
import { isAbsolute, join, relative } from 'path'
import { readFile, unlink, writeFile } from 'fs/promises'
import { readJson, writeJson } from './jsonFile'
import type { ProjectProfile } from '../../shared/types'

export type { ProjectProfile }

interface ProfileStore {
  version: 1
  /** Keyed by the project folder's absolute cwd. */
  profiles: Record<string, ProjectProfile>
}

const BEGIN = '<!-- cogpit:begin — Project AI profile, managed by Cogpit. Edit it in the app, not here. -->'
const END = '<!-- cogpit:end -->'
// Tolerant match: any historical begin-marker wording still gets replaced.
const BLOCK_RE = /[ \t]*<!-- cogpit:begin[\s\S]*?<!-- cogpit:end -->\r?\n?/

const TARGET_FILES = { agents: 'AGENTS.md', claude: 'CLAUDE.md', gemini: 'GEMINI.md' } as const

/** Store path: userData under Electron, ~/.cogpit for selftests/headless. */
function storePath(): string {
  if (process.env.COGPIT_PROFILE_STORE) return process.env.COGPIT_PROFILE_STORE
  try {
    // Lazy so the module stays importable outside Electron (selftests).
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { app } = require('electron') as typeof import('electron')
    return join(app.getPath('userData'), 'project-profiles.json')
  } catch {
    return join(homedir(), '.cogpit', 'project-profiles.json')
  }
}

async function loadStore(): Promise<ProfileStore> {
  const loaded = await readJson<Partial<ProfileStore>>(storePath(), {})
  return { version: 1, profiles: loaded.profiles ?? {} }
}

export async function getProfile(cwd: string): Promise<ProjectProfile | null> {
  const s = await loadStore()
  return s.profiles[cwd] ?? null
}

/** True when the profile carries nothing to materialize or inject. */
export function profileIsEmpty(p: ProjectProfile): boolean {
  return !p.instructions.trim() && p.contextFiles.length === 0
}

/** Render the managed block body for the instruction files. */
export function renderBlock(p: ProjectProfile): string {
  const lines: string[] = [BEGIN]
  if (p.instructions.trim()) lines.push(p.instructions.trim())
  if (p.contextFiles.length) {
    if (p.instructions.trim()) lines.push('')
    lines.push('Default context — read these files before working:')
    for (const f of p.contextFiles) lines.push(`@${f.replace(/\\/g, '/')}`)
  }
  lines.push(END)
  return lines.join('\n')
}

/** Insert or replace the managed block in a file's content (null = no file).
 *  The block lives at the TOP so every CLI sees it first; hand-written content
 *  around it is preserved byte-for-byte. */
export function upsertManagedBlock(existing: string | null, block: string): string {
  if (existing == null || existing.trim() === '') return `${block}\n`
  if (BLOCK_RE.test(existing)) return existing.replace(BLOCK_RE, `${block}\n`)
  return `${block}\n\n${existing}`
}

/** Remove the managed block; null = nothing left (the file can be deleted). */
export function removeManagedBlock(existing: string): string | null {
  const next = existing.replace(BLOCK_RE, '')
  return next.trim() === '' ? null : next
}

export interface MaterializeResult {
  written: string[]
  removed: string[]
}

/** Write/refresh the managed block in each enabled target file (and clean it
 *  out of disabled ones). A file that becomes empty after cleanup is deleted —
 *  it only ever held our block. */
export async function materializeProfile(cwd: string, p: ProjectProfile): Promise<MaterializeResult> {
  const res: MaterializeResult = { written: [], removed: [] }
  const block = renderBlock(p)
  for (const key of Object.keys(TARGET_FILES) as (keyof typeof TARGET_FILES)[]) {
    const name = TARGET_FILES[key]
    const file = join(cwd, name)
    let existing: string | null = null
    try {
      existing = await readFile(file, 'utf8')
    } catch {
      /* absent */
    }
    const active = p.targets[key] && !profileIsEmpty(p)
    if (active) {
      const next = upsertManagedBlock(existing, block)
      if (next !== existing) {
        await writeFile(file, next, 'utf8')
        res.written.push(name)
      }
    } else if (existing != null && BLOCK_RE.test(existing)) {
      const next = removeManagedBlock(existing)
      if (next == null) await unlink(file)
      else await writeFile(file, next, 'utf8')
      res.removed.push(name)
    }
  }
  return res
}

export async function setProfile(cwd: string, p: ProjectProfile): Promise<MaterializeResult> {
  const s = await loadStore()
  const clean: ProjectProfile = {
    instructions: String(p.instructions ?? ''),
    contextFiles: (p.contextFiles ?? []).filter((f) => typeof f === 'string' && f.trim()).slice(0, 20),
    targets: {
      agents: !!p.targets?.agents,
      claude: !!p.targets?.claude,
      gemini: !!p.targets?.gemini
    },
    defaultConnector: p.defaultConnector || null,
    defaultModel: p.defaultModel || null,
    updatedAt: new Date().toISOString()
  }
  if (profileIsEmpty(clean) && !clean.defaultConnector) delete s.profiles[cwd]
  else s.profiles[cwd] = clean
  await writeJson(storePath(), s)
  return materializeProfile(cwd, clean)
}

// Engines that read no instruction files (managed Ollama) get the profile as a
// system message instead. Context files are INLINED, with hard caps so a huge
// repo file can't blow the prompt.
const MAX_CONTEXT_FILES = 5
const MAX_FILE_CHARS = 8000
const MAX_TOTAL_CHARS = 24000

export async function buildProfileSystem(cwd: string): Promise<string | null> {
  const p = await getProfile(cwd)
  if (!p || profileIsEmpty(p)) return null
  const parts: string[] = []
  if (p.instructions.trim()) parts.push(p.instructions.trim())
  let total = parts.join('\n').length
  for (const rel of p.contextFiles.slice(0, MAX_CONTEXT_FILES)) {
    if (total >= MAX_TOTAL_CHARS) break
    const abs = isAbsolute(rel) ? rel : join(cwd, rel)
    // Context files must stay inside the project folder (or be explicit
    // absolute picks) — never follow `..` escapes from a stored profile.
    if (relative(cwd, abs).startsWith('..') && !isAbsolute(rel)) continue
    try {
      const raw = await readFile(abs, 'utf8')
      const chunk = raw.slice(0, Math.min(MAX_FILE_CHARS, MAX_TOTAL_CHARS - total))
      parts.push(`\n--- context file: ${rel} ---\n${chunk}`)
      total += chunk.length
    } catch {
      /* unreadable/missing — skip silently, the UI shows the configured list */
    }
  }
  const out = parts.join('\n').trim()
  return out || null
}
