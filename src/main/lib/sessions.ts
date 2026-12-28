import { readdir, stat } from 'fs/promises'
import { join, basename } from 'path'
import { guessProjectLabel } from './claudePaths'
import { type Dirent } from 'fs'
import type { ParsedSession, SessionAdapter } from '../adapters/types'
import { getCached, putCached, pruneCache, flushCache } from './cache'
import { getCustom, getHiddenProjects, loadMeta, type SessionCustom } from './meta'
import { recordCostSample } from './costTracker'
import { logger } from './logger'

export interface SessionSummary extends ParsedSession, SessionCustom {
  displayTitle: string
  projectKey: string
  connectorId: string
}

export interface ProjectSummary {
  key: string
  projectDir: string
  name: string
  cwd: string | null
  count: number
  agentCount: number
  lastActivity: string | null
  sizeBytes: number
  hidden: boolean
  connectors: string[]
  /** Estimated list-price cost summed across the project's sessions (USD). */
  costUsd: number
  /** Total tokens (input + output + cache) across the project's sessions. */
  totalTokens: number
}


export interface Stats {
  totalSessions: number
  totalAgents: number
  totalBytes: number
  projectCount: number
  lastActivity: string | null
  /** Estimated list-price cost summed across every session in the scan (USD). */
  totalCostUsd: number
  /** Total tokens across every session in the scan. */
  totalTokens: number
}

export interface ScanResult {
  sessions: SessionSummary[]
  projects: ProjectSummary[]
  stats: Stats
  generatedAt: string
  adapter: string
}

/** Run async mapper over items with a bounded concurrency pool. */
async function mapPool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let i = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++
      out[idx] = await fn(items[idx])
    }
  })
  await Promise.all(workers)
  return out
}

/** In-memory full-text index (sessionId -> lowercased conversation blob),
 *  rebuilt on every scan. Never sent to the renderer; queried via contentSearch. */
let contentIndex = new Map<string, string>()

/** Last-scan display titles, for main-side consumers (e.g. notifications). */
const titleById = new Map<string, string>()
export function sessionTitle(id: string): string | undefined {
  return titleById.get(id)
}

/** Return the ids of sessions whose conversation text contains the query. */
export function contentSearch(query: string): string[] {
  const q = query.trim().toLowerCase()
  if (!q) return []
  const out: string[] = []
  for (const [id, text] of contentIndex) {
    if (text.includes(q)) out.push(id)
  }
  return out
}

async function listProjectDirs(root: string): Promise<string[]> {
  try {
    const entries = await readdir(root, { withFileTypes: true })
    return entries.filter((e) => e.isDirectory()).map((e) => e.name)
  } catch {
    return []
  }
}

// Agent transcripts live at `<project>/<session-id>/subagents/agent-*.jsonl`,
// i.e. depth 2 below a project dir. Cap recursion at double that: enough slack to
// absorb a future extra level while still bounding a pathological tree. Symlinks
// are NOT followed (`Dirent.isDirectory()` is false for them), which also rules
// out directory cycles — Claude Code doesn't create symlinks under its store.
const MAX_SCAN_DEPTH = 4

/**
 * Collect every session file under a project dir, recursing into subdirectories.
 * Claude Code stores sub-agent transcripts one level down, in
 * `<project>/<session-id>/subagents/agent-*.jsonl` — so a flat readdir of the
 * project dir misses them entirely (that's why the agent count read as zero).
 * `projectDir` stays the top-level encoded dir so grouping + cwd inheritance are
 * unaffected.
 */
async function collectSessionFiles(
  dir: string,
  projectDir: string,
  isSessionFile: (name: string) => boolean,
  out: { filePath: string; projectDir: string }[],
  depth = 0
): Promise<void> {
  if (depth > MAX_SCAN_DEPTH) return
  let entries: Dirent[]
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const e of entries) {
    const full = join(dir, e.name)
    if (e.isDirectory()) {
      await collectSessionFiles(full, projectDir, isSessionFile, out, depth + 1)
    } else if (isSessionFile(e.name)) {
      out.push({ filePath: full, projectDir })
    }
  }
}

// Single-flight + short reuse: one watcher event used to trigger SEVERAL full
// scans at once (the renderer's rescan + one per connected phone), measured as
// two concurrent 1–2 s scans every ~5 s. Concurrent callers now share one scan,
// and a burst within REUSE_MS gets the previous result. Mutations that must be
// visible immediately (trash, rename, …) call invalidateScanCache() first.
let inflightScan: { key: string; promise: Promise<ScanResult> } | null = null
let lastScan: { key: string; at: number; result: ScanResult } | null = null
const SCAN_REUSE_MS = 1500

export function invalidateScanCache(): void {
  lastScan = null
}

/** Scan one or more connectors and merge their sessions into a single result.
 *  Each session is tagged with its `connectorId`; projects that span connectors
 *  (same real cwd) list every contributing connector. Passing a single connector
 *  reproduces the previous single-adapter behaviour exactly. */
export async function scanAll(adapters: SessionAdapter[]): Promise<ScanResult> {
  const key = adapters.map((a) => a.id).join('+')
  if (inflightScan && inflightScan.key === key) return inflightScan.promise
  if (lastScan && lastScan.key === key && Date.now() - lastScan.at < SCAN_REUSE_MS) return lastScan.result
  const promise = scanAllUncached(adapters)
    .then((result) => {
      lastScan = { key, at: Date.now(), result }
      return result
    })
    .finally(() => {
      inflightScan = null
    })
  inflightScan = { key, promise }
  return promise
}

async function scanAllUncached(adapters: SessionAdapter[]): Promise<ScanResult> {
  const t0 = Date.now()
  await loadMeta()
  const hiddenProjects = new Set(await getHiddenProjects())
  logger.debug('scan', 'start', { connectors: adapters.map((a) => a.id) })

  // Collect every session file across every connector's project tree, tagging each
  // file with the connector that owns it. Recurses into nested `<id>/subagents/`.
  const files: { filePath: string; projectDir: string; connectorId: string }[] = []
  for (const adapter of adapters) {
    const root = adapter.rootDir()
    const projectDirs = await listProjectDirs(root)
    const collected: { filePath: string; projectDir: string }[] = []
    for (const projectDir of projectDirs) {
      await collectSessionFiles(join(root, projectDir), projectDir, adapter.isSessionFile, collected)
    }
    for (const f of collected) files.push({ ...f, connectorId: adapter.id })
  }

  const livePaths = new Set(files.map((f) => f.filePath))
  const byId = new Map(adapters.map((a) => [a.id, a]))

  const parsed = await mapPool(files, 8, async ({ filePath, projectDir, connectorId }) => {
    try {
      const adapter = byId.get(connectorId)
      if (!adapter) return null
      const st = await stat(filePath)
      const cached = getCached(filePath, st.mtimeMs, st.size)
      if (cached) return { ...cached, connectorId }
      const res = await adapter.parse(filePath, projectDir)
      putCached(filePath, st.mtimeMs, st.size, res.session, res.searchText)
      return { data: res.session, searchText: res.searchText, connectorId }
    } catch {
      return null
    }
  })

  pruneCache(livePaths)
  await flushCache()

  // A cwd-less session inherits a sibling's real cwd (same connector + encoded
  // dir), so it joins the right project instead of spawning a phantom named from
  // the dir. Keyed per connector so two CLIs' dirs never cross-contaminate.
  const dirToCwd = new Map<string, string>()
  const dirKey = (connectorId: string, projectDir: string): string => `${connectorId} ${projectDir}`
  for (const p of parsed) {
    if (p?.data.cwd) {
      const k = dirKey(p.connectorId, p.data.projectDir)
      if (!dirToCwd.has(k)) dirToCwd.set(k, p.data.cwd)
    }
  }

  // session ids are uuids → unique across connectors, so a flat index is safe.
  const index = new Map<string, string>()
  const sessions: SessionSummary[] = []
  for (const p of parsed) {
    if (!p) continue
    index.set(p.data.id, p.searchText)
    const custom = getCustom(p.data.id)
    const resolvedCwd = p.data.cwd || dirToCwd.get(dirKey(p.connectorId, p.data.projectDir)) || null
    const projectKey = resolvedCwd || `dir:${p.data.projectDir}`
    const projectName = resolvedCwd ? basename(resolvedCwd) : guessProjectLabel(p.data.projectDir)
    sessions.push({
      ...p.data,
      ...custom,
      projectName,
      displayTitle: custom.customTitle || p.data.title,
      projectKey,
      connectorId: p.connectorId
    })
  }
  contentIndex = index
  titleById.clear()
  for (const s of sessions) titleById.set(s.id, s.displayTitle)

  // Build per-project rollups, keyed by the real cwd (merges duplicate dirs, and
  // sessions of the same folder from different connectors).
  const projectMap = new Map<string, ProjectSummary>()
  for (const s of sessions) {
    let proj = projectMap.get(s.projectKey)
    if (!proj) {
      proj = {
        key: s.projectKey,
        projectDir: s.projectDir,
        name: s.projectName,
        cwd: s.projectKey.startsWith('dir:') ? null : s.projectKey,
        count: 0,
        agentCount: 0,
        lastActivity: null,
        sizeBytes: 0,
        hidden: hiddenProjects.has(s.projectKey),
        connectors: [],
        costUsd: 0,
        totalTokens: 0
      }
      projectMap.set(s.projectKey, proj)
    }
    if (s.isAgent) proj.agentCount++
    else proj.count++
    proj.sizeBytes += s.sizeBytes
    if (!proj.connectors.includes(s.connectorId)) proj.connectors.push(s.connectorId)
    proj.costUsd += s.usage.costUsd ?? 0
    proj.totalTokens += s.usage.totalTokens
    if (s.updatedAt && (!proj.lastActivity || s.updatedAt > proj.lastActivity)) {
      proj.lastActivity = s.updatedAt
    }
  }

  const projects = [...projectMap.values()].sort((a, b) =>
    (b.lastActivity ?? '').localeCompare(a.lastActivity ?? '')
  )

  const stats: Stats = {
    totalSessions: sessions.filter((s) => !s.isAgent).length,
    totalAgents: sessions.filter((s) => s.isAgent).length,
    totalBytes: sessions.reduce((n, s) => n + s.sizeBytes, 0),
    projectCount: projects.length,
    lastActivity: projects[0]?.lastActivity ?? null,
    totalCostUsd: sessions.reduce((n, s) => n + (s.usage.costUsd ?? 0), 0),
    totalTokens: sessions.reduce((n, s) => n + s.usage.totalTokens, 0)
  }

  logger.info('scan', 'done', {
    files: files.length,
    sessions: stats.totalSessions,
    agents: stats.totalAgents,
    projects: projects.length,
    ms: Date.now() - t0
  })

  // Feed the per-day cost accrual (budget alert) — every scan knows the global
  // estimated cost; the tracker differences successive samples.
  recordCostSample(stats.totalCostUsd)

  return {
    sessions,
    projects,
    stats,
    generatedAt: new Date().toISOString(),
    adapter: adapters[0]?.id ?? ''
  }
}

// Transcript reading is format-specific, so it lives with each adapter — see
// `readTranscriptFor` in `../adapters` and `TranscriptMessage` in `../adapters/types`.
