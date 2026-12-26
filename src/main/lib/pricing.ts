/**
 * Token-cost estimation for Claude Code sessions.
 *
 * Costs are an ESTIMATE based on Anthropic's public list prices (USD per million
 * tokens) as of PRICES_AS_OF. They are NOT a bill: your real spend depends on
 * your plan (a Claude Pro/Max subscription has no per-token charge at all),
 * negotiated/enterprise rates, batch or priority tiers, and price changes since
 * the date below. Read the figure as "what this conversation would cost at list
 * API prices" — a consistent relative signal across sessions, not an invoice.
 *
 * To match what you actually pay, edit RATES (and the cache multipliers) below.
 * Keep PRICES_AS_OF and the i18n disclaimer (`panel.costDisclaimer`) in sync.
 */

import type { TokenUsage } from '../adapters/types'

/** Public list prices, USD per 1,000,000 tokens. */
export interface ModelRate {
  /** Fresh (uncached) input tokens. */
  input: number
  /** Output tokens. */
  output: number
  /** Cache multipliers relative to `input` when a vendor deviates from the
   *  Anthropic defaults (read 0.1×, write-5m 1.25×, write-1h 2×). */
  cacheReadMult?: number
  cacheWrite5mMult?: number
  cacheWrite1hMult?: number
}

/** Human-readable month the RATES below were last checked against list prices. */
export const PRICES_AS_OF = '2026-12'

// Default cache multipliers over the model's base input price (Anthropic list
// pricing is uniform across models on these; other vendors override per rate).
const CACHE_READ_MULT = 0.1 // a cache hit
const CACHE_WRITE_5M_MULT = 1.25 // writing a 5-minute cache entry
const CACHE_WRITE_1H_MULT = 2.0 // writing a 1-hour cache entry

const PER_MILLION = 1_000_000

/**
 * Resolve a raw model id (e.g. "claude-opus-4-8", "claude-3-5-haiku-20241022")
 * to its list rate. Matches by family + version substrings so dated snapshots
 * and bare aliases both resolve. Returns null for an unknown id — the caller
 * then shows token counts but no cost rather than guessing a price.
 */
export function rateFor(model: string): ModelRate | null {
  const m = model.toLowerCase()
  if (!m || m.includes('synthetic')) return null

  // Frontier (Fable 5 / Mythos 5).
  if (m.includes('fable') || m.includes('mythos')) return { input: 10, output: 50 }

  // Haiku family.
  if (m.includes('haiku')) {
    if (m.includes('haiku-4') || m.includes('4-5-haiku')) return { input: 1, output: 5 } // 4.5
    if (m.includes('haiku-3-5') || m.includes('3-5-haiku')) return { input: 0.8, output: 4 } // 3.5
    if (m.includes('haiku-3') || m.includes('3-haiku')) return { input: 0.25, output: 1.25 } // 3
    return { input: 1, output: 5 } // unknown haiku → current
  }

  // Sonnet family — uniform at list price across 3.x / 4.x tiers.
  if (m.includes('sonnet')) return { input: 3, output: 15 }

  // Opus family — 4.5+ dropped to $5/$25; 4.0/4.1 and Opus 3 are the old $15/$75.
  if (m.includes('opus')) {
    if (/opus-4-[5-9]/.test(m)) return { input: 5, output: 25 } // 4.5 .. 4.9
    if (/opus-4-[01]\b/.test(m) || m.includes('opus-4-2025') || m.includes('opus-3') || m.includes('3-opus')) {
      return { input: 15, output: 75 } // 4.0 / 4.1 / Opus 3
    }
    return { input: 5, output: 25 } // unknown opus → current
  }

  // Google Gemini 3 tier (Antigravity models): Helium/Hydrogen are $1.50/$7.50,
  // cached input $0.075 (0.05×) via implicit caching only — no write charge.
  // Thinking tokens are billed as output (the CLI already counts them there).
  if (m.includes('helium') || m.includes('hydrogen')) {
    return { input: 1.5, output: 7.5, cacheReadMult: 0.05, cacheWrite5mMult: 0, cacheWrite1hMult: 0 }
  }

  // OpenAI Codex models: GPT-6.2/6.3 Astra are $8/$40, cached input $0.40
  // (0.05×); cache writes aren't billed separately (counted as plain input).
  if (m.includes('astra')) {
    return { input: 8, output: 40, cacheReadMult: 0.05, cacheWrite5mMult: 0, cacheWrite1hMult: 0 }
  }

  return null
}

/** Per-model token tallies, split so cache writes can be priced by TTL. */
export interface ModelUsageBucket {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWrite5mTokens: number
  cacheWrite1hTokens: number
}

export function emptyBucket(): ModelUsageBucket {
  return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWrite5mTokens: 0, cacheWrite1hTokens: 0 }
}

/** Cost of one model's bucket at its list rate, or null if the model is unknown. */
export function costForModel(model: string, b: ModelUsageBucket): number | null {
  const r = rateFor(model)
  if (!r) return null
  const dollars =
    b.inputTokens * r.input +
    b.outputTokens * r.output +
    b.cacheReadTokens * r.input * (r.cacheReadMult ?? CACHE_READ_MULT) +
    b.cacheWrite5mTokens * r.input * (r.cacheWrite5mMult ?? CACHE_WRITE_5M_MULT) +
    b.cacheWrite1hTokens * r.input * (r.cacheWrite1hMult ?? CACHE_WRITE_1H_MULT)
  return dollars / PER_MILLION
}

/** Fold per-model buckets into a single display-ready TokenUsage (+ estimated cost). */
export function summarizeUsage(byModel: Map<string, ModelUsageBucket>): TokenUsage {
  let inputTokens = 0
  let outputTokens = 0
  let cacheReadTokens = 0
  let cacheWriteTokens = 0
  let costUsd = 0
  let priced = false
  const models: string[] = []
  for (const [model, b] of byModel) {
    models.push(model)
    inputTokens += b.inputTokens
    outputTokens += b.outputTokens
    cacheReadTokens += b.cacheReadTokens
    cacheWriteTokens += b.cacheWrite5mTokens + b.cacheWrite1hTokens
    const c = costForModel(model, b)
    if (c !== null) {
      costUsd += c
      priced = true
    }
  }
  return {
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    totalTokens: inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens,
    costUsd: priced ? costUsd : null,
    models
  }
}

export function emptyUsage(): TokenUsage {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    totalTokens: 0,
    costUsd: null,
    models: []
  }
}
