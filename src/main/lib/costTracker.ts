/**
 * Per-day cost accrual + daily budget alert (phase 3 of #62).
 *
 * Session usage isn't dated per token, so the daily figure is built by
 * DIFFERENCING successive scans: every scan knows the global estimated cost of
 * the whole library; any increase since the previous sample is attributed to
 * today. Imperfect by design (a restart between two samples loses nothing —
 * the baseline is persisted), but honest enough for a budget alarm.
 *
 * The alert fires at most once per day, when today's accrued cost crosses the
 * `dailyBudgetUsd` setting (0 = off).
 */
import { join } from 'path'
import { homedir } from 'os'
import { readJson, writeJson } from './jsonFile'
import { getSettings } from './meta'
import { notifyBudget } from './notify'
import { logger } from './logger'

interface CostStore {
  version: 1
  /** Global library cost at the last sample (the differencing baseline). */
  lastTotalUsd: number
  /** Accrued cost per local day, YYYY-MM-DD. */
  days: Record<string, number>
  /** Day the budget alert already fired for. */
  notifiedOn: string | null
}

function storePath(): string {
  if (process.env.COGPIT_COST_STORE) return process.env.COGPIT_COST_STORE
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { app } = require('electron') as typeof import('electron')
    return join(app.getPath('userData'), 'cost-days.json')
  } catch {
    return join(homedir(), '.cogpit', 'cost-days.json')
  }
}

function todayKey(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

let pending: Promise<void> = Promise.resolve()

/** Feed one scan's global estimated cost. Serialized — scans can overlap. */
export function recordCostSample(totalUsd: number): void {
  pending = pending.then(() => sample(totalUsd)).catch(() => {})
}

async function sample(totalUsd: number): Promise<void> {
  if (!Number.isFinite(totalUsd) || totalUsd <= 0) return
  const s = await readJson<Partial<CostStore>>(storePath(), {})
  const store: CostStore = {
    version: 1,
    lastTotalUsd: s.lastTotalUsd ?? 0,
    days: s.days ?? {},
    notifiedOn: s.notifiedOn ?? null
  }
  const delta = totalUsd - store.lastTotalUsd
  // First-ever sample just sets the baseline; deletions make the total DROP —
  // re-baseline without accruing anything.
  if (store.lastTotalUsd > 0 && delta > 0) {
    const key = todayKey()
    store.days[key] = (store.days[key] ?? 0) + delta
    // Keep a rolling ~90 days.
    const keys = Object.keys(store.days).sort()
    for (const k of keys.slice(0, Math.max(0, keys.length - 90))) delete store.days[k]
  }
  store.lastTotalUsd = totalUsd
  await writeJson(storePath(), store)

  const budget = (await getSettings()).dailyBudgetUsd
  const today = store.days[todayKey()] ?? 0
  if (budget > 0 && today >= budget && store.notifiedOn !== todayKey()) {
    store.notifiedOn = todayKey()
    await writeJson(storePath(), store)
    logger.info('cost', 'daily budget crossed', { today, budget })
    void notifyBudget(today, budget)
  }
}

/** Last 30 accrued days, most recent first (for future UI). */
export async function getCostDays(): Promise<{ date: string; usd: number }[]> {
  const s = await readJson<Partial<CostStore>>(storePath(), {})
  return Object.entries(s.days ?? {})
    .sort(([a], [b]) => b.localeCompare(a))
    .slice(0, 30)
    .map(([date, usd]) => ({ date, usd }))
}
