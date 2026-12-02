import fs from 'fs';

export interface ModelPrice { inputPerM: number; outputPerM: number }

/**
 * Standard (non-batch, non-cached) USD per 1M tokens, checked against:
 *  - https://developers.openai.com/api/docs/pricing  (openai.com/api/pricing)
 *  - https://platform.claude.com/docs/en/about-claude/pricing
 *  - https://aistudio.google.com/docs/pricing  (ai.google.dev/gemini-api/docs/pricing)
 * Models with prompt-length tiers (claude-haiku-5-5, gemini-3.1-pro-preview) are left out: unknown → cost null.
 * gemini-3.6/3.8-flash rise to 1.50/7.50 on 2027-01-01; override with OBSURVE_PRICING.
 */
export const PRICING_AS_OF = '2026-12-02';

const p = (inputPerM: number, outputPerM: number): ModelPrice => ({ inputPerM, outputPerM });

export const DEFAULT_PRICING: Record<string, ModelPrice> = Object.assign(Object.create(null), {
  // OpenAI
  'gpt-5.6-sol': p(5, 30), 'gpt-5.6-terra': p(2, 12), 'gpt-5.6-luna': p(0.2, 1.2),
  'gpt-5.5': p(5, 30), 'gpt-5.5-pro': p(30, 180),
  'gpt-5.4': p(2.5, 15), 'gpt-5.4-pro': p(30, 180), 'gpt-5.4-mini': p(0.75, 4.5), 'gpt-5.4-nano': p(0.2, 1.25),
  'gpt-5': p(1.25, 10), 'gpt-5-mini': p(0.25, 2), 'gpt-5-nano': p(0.05, 0.4),
  'gpt-4.1': p(2, 8), 'gpt-4.1-mini': p(0.4, 1.6),
  'gpt-4o': p(2.5, 10), 'gpt-4o-mini': p(0.15, 0.6),
  // Anthropic
  'claude-fable-5-2': p(8, 40),
  'claude-opus-5-5': p(4, 20), 'claude-opus-5': p(5, 25), 'claude-opus-4-8': p(5, 25),
  'claude-sonnet-5-5': p(2, 10), 'claude-sonnet-5': p(2, 10), 'claude-sonnet-4-6': p(3, 15),
  'claude-haiku-4-5': p(1, 5),
  // Google
  'gemini-3.8-flash': p(0.75, 3.75), 'gemini-3.6-flash': p(0.75, 3.75),
  'gemini-3.5-flash-lite': p(0.3, 2.5), 'gemini-3.1-flash-lite': p(0.25, 1.5), 'gemini-2.5-flash-lite': p(0.1, 0.4),
});

const valid = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0;

/** Defaults overlaid with a JSON file `{ "<prefix>": { inputPerM, outputPerM } }`. Never throws. */
export function loadPricing(path: string | undefined = process.env.OBSURVE_PRICING): Record<string, ModelPrice> {
  const table: Record<string, ModelPrice> = Object.assign(Object.create(null), DEFAULT_PRICING);
  if (!path) return table;
  try {
    const raw = JSON.parse(fs.readFileSync(path, 'utf8'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('expected a JSON object');
    let bad = 0;
    for (const [k, v] of Object.entries<any>(raw)) {
      if (v && valid(v.inputPerM) && valid(v.outputPerM)) table[k.toLowerCase()] = p(v.inputPerM, v.outputPerM);
      else bad++;
    }
    if (bad) console.warn(`OBSURVE_PRICING: ignored ${bad} invalid entr${bad === 1 ? 'y' : 'ies'} in ${path}`);
  } catch (e) {
    console.warn(`OBSURVE_PRICING: cannot use ${path} (${(e as Error).message}); using default prices`);
  }
  return table;
}

// A model matches a prefix only exactly or with a date suffix, so "gpt-4.1-nano" never borrows "gpt-4.1"'s price.
const DATE_SUFFIX = /^(-\d{4}-\d{2}-\d{2}|-\d{8})?$/;

/** Longest case-insensitive prefix match; null when the model is unknown. */
export function priceFor(model: string, table: Record<string, ModelPrice>): ModelPrice | null {
  const m = String(model || '').toLowerCase();
  let best: string | null = null;
  for (const k in table) {
    if (m.startsWith(k) && DATE_SUFFIX.test(m.slice(k.length)) && (best === null || k.length > best.length)) best = k;
  }
  return best === null ? null : table[best];
}
