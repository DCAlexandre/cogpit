/**
 * Scheduled routines — phase 3 of the piloting vision (#62).
 *
 * A routine = a prompt run on a schedule (every N hours / daily at HH:MM) in a
 * project folder, by an engine (Claude via the SDK or a local Ollama model).
 * Each run creates a fresh UNIVERSAL conversation tagged with the routine name
 * (⏱ prefix in the library), so results are listed, readable, searchable and
 * COSTED like any other conversation. Completion and failure raise desktop
 * notifications; connected phones learn through the usual 'sessions-changed'.
 *
 * Constraint stated in #62: runs happen while the PC (and Cogpit) are up — no
 * cloud, no daemon. A missed slot simply runs at the next tick once due.
 */
import { BrowserWindow } from 'electron'
import { join } from 'path'
import { homedir } from 'os'
import { randomUUID } from 'crypto'
import { readJson, writeJson } from './jsonFile'
import { universalNewChat, universalRun } from '../chat/universal'
import { notifyRoutine } from './notify'
import { invalidateScanCache } from './sessions'
import { logger } from './logger'

import type { Routine } from '../../shared/types'

export type { Routine }

interface RoutineStore {
  version: 1
  routines: Routine[]
}

function storePath(): string {
  if (process.env.COGPIT_ROUTINES_STORE) return process.env.COGPIT_ROUTINES_STORE
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { app } = require('electron') as typeof import('electron')
    return join(app.getPath('userData'), 'routines.json')
  } catch {
    return join(homedir(), '.cogpit', 'routines.json')
  }
}

async function loadStore(): Promise<RoutineStore> {
  const s = await readJson<Partial<RoutineStore>>(storePath(), {})
  return { version: 1, routines: s.routines ?? [] }
}

export async function listRoutines(): Promise<Routine[]> {
  return (await loadStore()).routines
}

export async function saveRoutine(input: Partial<Routine> & { name: string; cwd: string; prompt: string }): Promise<Routine> {
  const s = await loadStore()
  const existing = input.id ? s.routines.find((r) => r.id === input.id) : undefined
  const routine: Routine = {
    id: existing?.id ?? randomUUID(),
    name: input.name.trim().slice(0, 80),
    cwd: input.cwd,
    engine: input.engine === 'claude-code' ? 'claude-code' : 'ollama',
    model: input.model || null,
    prompt: input.prompt,
    schedule:
      input.schedule?.kind === 'daily'
        ? { kind: 'daily', time: /^\d{2}:\d{2}$/.test(input.schedule.time ?? '') ? input.schedule.time : '09:00' }
        : { kind: 'interval', hours: Math.max(1, Math.min(168, Math.round(input.schedule?.hours ?? 24))) },
    enabled: input.enabled !== false,
    createdAt: existing?.createdAt ?? new Date().toISOString(),
    lastRunAt: existing?.lastRunAt ?? null,
    lastStatus: existing?.lastStatus ?? null,
    lastError: existing?.lastError ?? null
  }
  const next = s.routines.filter((r) => r.id !== routine.id)
  next.push(routine)
  await writeJson(storePath(), { version: 1, routines: next })
  return routine
}

export async function deleteRoutine(id: string): Promise<void> {
  const s = await loadStore()
  await writeJson(storePath(), { version: 1, routines: s.routines.filter((r) => r.id !== id) })
}

/** Pure due-check (exported for the selftest). `now` = epoch ms. */
export function isDue(r: Routine, now: number): boolean {
  if (!r.enabled) return false
  if (r.schedule.kind === 'interval') {
    const base = Date.parse(r.lastRunAt ?? r.createdAt)
    return now >= base + (r.schedule.hours ?? 24) * 3_600_000
  }
  // daily: due once past today's HH:MM, if not already run since that slot.
  const [hh, mm] = (r.schedule.time ?? '09:00').split(':').map(Number)
  const slot = new Date(now)
  slot.setHours(hh, mm, 0, 0)
  if (now < slot.getTime()) return false
  return !r.lastRunAt || Date.parse(r.lastRunAt) < slot.getTime()
}

// One run at a time per routine (and a global in-flight set).
const running = new Set<string>()

function broadcastChanged(): void {
  invalidateScanCache()
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.webContents.isDestroyed()) w.webContents.send('sessions:changed')
  }
}

/** Run a routine NOW (scheduler tick or the UI's ▶ button). */
export async function runRoutine(id: string): Promise<void> {
  if (running.has(id)) return
  const s = await loadStore()
  const r = s.routines.find((x) => x.id === id)
  if (!r) return
  running.add(id)
  logger.info('routine', 'run start', { id: r.id, name: r.name, engine: r.engine })
  let failure: string | null = null
  try {
    const conv = await universalNewChat(r.cwd, r.engine, r.model, { routine: { id: r.id, name: r.name } })
    broadcastChanged()
    await new Promise<void>((resolve) => {
      let err: string | null = null
      void universalRun(
        { sessionId: conv.sessionId, filePath: conv.filePath, text: r.prompt },
        {
          onBusy: (busy) => {
            if (!busy) {
              failure = err
              resolve()
            }
          },
          onError: (text) => {
            err = text
          },
          onChanged: broadcastChanged,
          // Routines run unattended: a limit counts as a failure (no one taps).
          onLimit: (engine) => {
            err = `limit reached on ${engine}`
          }
        }
      )
    })
  } catch (e) {
    failure = String((e as Error)?.message ?? e)
  } finally {
    running.delete(id)
  }
  // Persist the outcome and tell the human.
  const s2 = await loadStore()
  const r2 = s2.routines.find((x) => x.id === id)
  if (r2) {
    r2.lastRunAt = new Date().toISOString()
    r2.lastStatus = failure ? 'error' : 'ok'
    r2.lastError = failure
    await writeJson(storePath(), s2)
  }
  logger.info('routine', 'run done', { id, name: r.name, ok: !failure, err: failure ?? undefined })
  void notifyRoutine(r.name, !failure, failure)
}

let timer: NodeJS.Timeout | null = null

/** Tick every 30 s; due routines run sequentially (cheap, predictable). */
export function startRoutineScheduler(): void {
  stopRoutineScheduler()
  timer = setInterval(() => {
    void (async () => {
      const routines = await listRoutines().catch(() => [] as Routine[])
      const now = Date.now()
      for (const r of routines) {
        if (isDue(r, now) && !running.has(r.id)) await runRoutine(r.id)
      }
    })()
  }, 30_000)
}

export function stopRoutineScheduler(): void {
  if (timer) clearInterval(timer)
  timer = null
}
