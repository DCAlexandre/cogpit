/**
 * Self-test for the token-cost estimator (src/main/lib/pricing.ts).
 *
 * Run: `node scripts/pricing-selftest.ts`  (Node 23+ strips the TS types).
 * Pure functions, no Electron/runtime deps — safe to run headless in CI.
 */
import {
  rateFor,
  costForModel,
  summarizeUsage,
  emptyBucket,
  type ModelUsageBucket
} from '../src/main/lib/pricing.ts'

let failures = 0
function ok(cond: boolean, msg: string): void {
  if (cond) {
    console.log(`  ✓ ${msg}`)
  } else {
    failures++
    console.error(`  ✗ ${msg}`)
  }
}
function approx(a: number, b: number, eps = 1e-6): boolean {
  return Math.abs(a - b) <= eps
}

console.log('rateFor — model id → list price')
ok(JSON.stringify(rateFor('claude-opus-4-8')) === JSON.stringify({ input: 5, output: 25 }), 'opus 4.8 = $5/$25')
ok(JSON.stringify(rateFor('claude-opus-4-5')) === JSON.stringify({ input: 5, output: 25 }), 'opus 4.5 = $5/$25')
ok(JSON.stringify(rateFor('claude-opus-4-1-20250805')) === JSON.stringify({ input: 15, output: 75 }), 'opus 4.1 = $15/$75')
ok(JSON.stringify(rateFor('claude-opus-4-20250514')) === JSON.stringify({ input: 15, output: 75 }), 'opus 4.0 = $15/$75')
ok(JSON.stringify(rateFor('claude-3-opus-20240229')) === JSON.stringify({ input: 15, output: 75 }), 'opus 3 = $15/$75')
ok(JSON.stringify(rateFor('claude-sonnet-4-6')) === JSON.stringify({ input: 3, output: 15 }), 'sonnet 4.6 = $3/$15')
ok(JSON.stringify(rateFor('claude-3-5-sonnet-20241022')) === JSON.stringify({ input: 3, output: 15 }), 'sonnet 3.5 = $3/$15')
ok(JSON.stringify(rateFor('claude-haiku-4-5')) === JSON.stringify({ input: 1, output: 5 }), 'haiku 4.5 = $1/$5')
ok(JSON.stringify(rateFor('claude-3-5-haiku-20241022')) === JSON.stringify({ input: 0.8, output: 4 }), 'haiku 3.5 = $0.80/$4')
ok(JSON.stringify(rateFor('claude-3-haiku-20240307')) === JSON.stringify({ input: 0.25, output: 1.25 }), 'haiku 3 = $0.25/$1.25')
ok(JSON.stringify(rateFor('claude-fable-5')) === JSON.stringify({ input: 10, output: 50 }), 'fable 5 = $10/$50')
ok(rateFor('<synthetic>') === null, 'synthetic → unpriced (null)')
ok(rateFor('gpt-4o') === null, 'unknown model → unpriced (null)')
ok(rateFor('gemini-helium-high')?.input === 1.5 && rateFor('gemini-helium-high')?.output === 7.5, 'gemini helium = $1.50/$7.50')
ok(rateFor('gemini-hydrogen')?.input === 1.5, 'gemini hydrogen priced like helium')
ok(rateFor('gpt-6.3-astra')?.input === 8 && rateFor('gpt-6.3-astra')?.output === 40, 'gpt-6.3 astra = $8/$40')

console.log('costForModel — cache multipliers (read 0.1x, write-5m 1.25x, write-1h 2x of input)')
const oneEach: ModelUsageBucket = {
  inputTokens: 1_000_000,
  outputTokens: 1_000_000,
  cacheReadTokens: 1_000_000,
  cacheWrite5mTokens: 1_000_000,
  cacheWrite1hTokens: 1_000_000
}
// opus 4.8: 5 + 25 + 0.5 + 6.25 + 10 = 46.75
ok(approx(costForModel('claude-opus-4-8', oneEach) ?? -1, 46.75), 'opus 4.8 one-million-each = $46.75')
ok(costForModel('gpt-4o', oneEach) === null, 'unpriced model → null cost')
// vendor cache overrides: helium reads at 0.05x, no write charge → 1.5+7.5+0.075
ok(approx(costForModel('gemini-helium-high', oneEach) ?? -1, 9.075), 'helium one-million-each = $9.075 (0.05x reads, free writes)')
// astra: 8 + 40 + 0.4 (cached $0.40/M), writes not billed separately
ok(approx(costForModel('gpt-6.3-astra', oneEach) ?? -1, 48.4), 'astra one-million-each = $48.40')

// Real sample shape from a live .jsonl (opus 4.8, 1h cache write).
const sample: ModelUsageBucket = {
  inputTokens: 8856,
  outputTokens: 957,
  cacheReadTokens: 25606,
  cacheWrite5mTokens: 0,
  cacheWrite1hTokens: 824
}
// (8856*5 + 957*25 + 25606*0.5 + 824*10) / 1e6 = 0.089248
ok(approx(costForModel('claude-opus-4-8', sample) ?? -1, 0.089248), 'live sample = $0.089248')

console.log('summarizeUsage — folds models, totals tokens, prices what it can')
const byModel = new Map<string, ModelUsageBucket>()
byModel.set('claude-opus-4-8', { ...emptyBucket(), inputTokens: 1_000_000, outputTokens: 1_000_000 }) // $30
byModel.set('mystery-model', { ...emptyBucket(), inputTokens: 500_000 }) // unpriced
const u = summarizeUsage(byModel)
ok(u.inputTokens === 1_500_000, 'inputTokens summed across models')
ok(u.outputTokens === 1_000_000, 'outputTokens summed')
ok(u.totalTokens === 2_500_000, 'totalTokens = in+out+cacheRead+cacheWrite')
ok(approx(u.costUsd ?? -1, 30), 'costUsd = priced models only ($30), unpriced ignored')
ok(u.models.length === 2 && u.models.includes('mystery-model'), 'all model ids retained')

const empty = summarizeUsage(new Map())
ok(empty.totalTokens === 0 && empty.costUsd === null, 'no usage → zero tokens, null cost')

console.log(failures === 0 ? '\nALL GREEN' : `\n${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
