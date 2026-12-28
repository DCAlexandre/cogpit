/**
 * Read-only repo tools for LOCAL models (phase 2.5 of the piloting vision,
 * issue #62): give an Ollama conversation the same "look at the files before
 * answering" reflex Claude has — without any write capability.
 *
 * Hard rules:
 *  - READ ONLY. No tool writes, deletes or executes anything.
 *  - Sandboxed to the conversation's cwd: absolute paths and `..` escapes are
 *    refused (same rule as the project profiles' context files).
 *  - Hard caps everywhere (file count, chars, matches, file size, depth) so a
 *    model can't blow the prompt or grind the disk.
 *
 * Executed by the tool-calling loop in chat/ollama.ts; results are returned to
 * the model as `tool` messages and never persisted in the conversation store.
 */
import { readdir, readFile, stat } from 'fs/promises'
import { isAbsolute, join, relative } from 'path'

export interface ToolSpec {
  type: 'function'
  function: { name: string; description: string; parameters: object }
}

/** Tool declarations sent to the endpoint (`tools` field of /api/chat). */
export const REPO_TOOLS: ToolSpec[] = [
  {
    type: 'function',
    function: {
      name: 'list_files',
      description:
        'List the files of the project folder (relative paths). Optional substring filter. Use it first to discover the layout.',
      parameters: {
        type: 'object',
        properties: {
          filter: { type: 'string', description: 'Only list paths containing this substring (case-insensitive).' }
        }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Read a file of the project folder (UTF-8, truncated beyond 16k characters).',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Project-relative path, as returned by list_files.' }
        },
        required: ['path']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'grep',
      description: 'Search a regular expression in the project files; returns "path:line: text" matches.',
      parameters: {
        type: 'object',
        properties: {
          pattern: { type: 'string', description: 'JavaScript regular expression to search for.' },
          ext: { type: 'string', description: 'Optional comma-separated extension filter, e.g. "ts,tsx,md".' }
        },
        required: ['pattern']
      }
    }
  }
]

const IGNORED_DIRS = new Set(['node_modules', '.git', 'dist', 'out', 'build', '.next', 'coverage', '.gradle', 'android'])
const MAX_FILES = 200
const MAX_READ_CHARS = 16000
const MAX_GREP_MATCHES = 50
const MAX_GREP_FILE_BYTES = 1_000_000
const MAX_DEPTH = 8
const MAX_WALK = 5000 // absolute ceiling on visited entries, pathological trees

/** Resolve a tool path against the sandbox root; null = refused. */
export function resolveSafe(cwd: string, p: unknown): string | null {
  if (typeof p !== 'string' || !p.trim() || isAbsolute(p)) return null
  const abs = join(cwd, p)
  const rel = relative(cwd, abs)
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return null
  return abs
}

async function walk(cwd: string): Promise<string[]> {
  const out: string[] = []
  let visited = 0
  const rec = async (dir: string, depth: number): Promise<void> => {
    if (depth > MAX_DEPTH || visited > MAX_WALK) return
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      if (++visited > MAX_WALK) return
      if (e.isDirectory()) {
        if (!IGNORED_DIRS.has(e.name) && !e.name.startsWith('.')) await rec(join(dir, e.name), depth + 1)
      } else if (e.isFile()) {
        out.push(relative(cwd, join(dir, e.name)).replace(/\\/g, '/'))
      }
    }
  }
  await rec(cwd, 0)
  return out
}

/** Execute one tool call. Always resolves to a STRING for the model — errors
 *  included, so the loop never breaks on a bad argument. */
export async function runRepoTool(cwd: string, name: string, args: Record<string, unknown>): Promise<string> {
  try {
    switch (name) {
      case 'list_files': {
        let files = await walk(cwd)
        const f = typeof args.filter === 'string' ? args.filter.toLowerCase() : ''
        if (f) files = files.filter((p) => p.toLowerCase().includes(f))
        const total = files.length
        files = files.slice(0, MAX_FILES)
        return files.length === 0
          ? 'No files found.'
          : files.join('\n') + (total > files.length ? `\n… (${total - files.length} more, refine with "filter")` : '')
      }
      case 'read_file': {
        const abs = resolveSafe(cwd, args.path)
        if (!abs) return 'Refused: path must be relative to the project folder (no .. or absolute paths).'
        const st = await stat(abs)
        if (!st.isFile()) return 'Not a file.'
        if (st.size > 4_000_000) return `Refused: file too large (${st.size} bytes).`
        const raw = await readFile(abs, 'utf8')
        return raw.length > MAX_READ_CHARS ? raw.slice(0, MAX_READ_CHARS) + `\n… (truncated, ${raw.length} chars total)` : raw
      }
      case 'grep': {
        if (typeof args.pattern !== 'string' || !args.pattern) return 'Missing "pattern".'
        let re: RegExp
        try {
          re = new RegExp(args.pattern, 'i')
        } catch (e) {
          return `Invalid regular expression: ${String(e)}`
        }
        const exts =
          typeof args.ext === 'string' && args.ext.trim()
            ? new Set(
                args.ext
                  .split(',')
                  .map((x) => x.trim().replace(/^\./, '').toLowerCase())
                  .filter(Boolean)
              )
            : null
        const files = await walk(cwd)
        const hits: string[] = []
        for (const rel of files) {
          if (hits.length >= MAX_GREP_MATCHES) break
          if (exts) {
            const dot = rel.lastIndexOf('.')
            if (dot < 0 || !exts.has(rel.slice(dot + 1).toLowerCase())) continue
          }
          const abs = join(cwd, rel)
          try {
            const st = await stat(abs)
            if (st.size > MAX_GREP_FILE_BYTES) continue
            const lines = (await readFile(abs, 'utf8')).split('\n')
            for (let i = 0; i < lines.length && hits.length < MAX_GREP_MATCHES; i++) {
              if (re.test(lines[i])) hits.push(`${rel}:${i + 1}: ${lines[i].trim().slice(0, 200)}`)
            }
          } catch {
            /* unreadable/binary — skip */
          }
        }
        return hits.length ? hits.join('\n') : 'No matches.'
      }
      default:
        return `Unknown tool: ${name}`
    }
  } catch (e) {
    return `Tool error: ${String((e as Error)?.message ?? e)}`
  }
}
