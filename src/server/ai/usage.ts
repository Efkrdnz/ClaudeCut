import { db, getSetting } from '../db';
import type { UsageSummary } from '../../shared/types';

export function recordUsage(u: {
  provider: 'claude' | 'gemini' | 'fish'; // fish: input = characters spoken (not tokens)
  model?: string;
  task: string;
  /** Fresh input (including what was written to the prompt cache). */
  input: number;
  output: number;
  /** Input read from the prompt cache. */
  cached?: number;
  cost?: number;
}) {
  db.prepare('INSERT INTO usage (provider,model,task,input_tokens,output_tokens,cached_tokens,cost_usd) VALUES (?,?,?,?,?,?,?)').run(
    u.provider,
    u.model ?? null,
    u.task,
    u.input,
    u.output,
    u.cached ?? 0,
    u.cost ?? 0,
  );
}

/** Tokens used this calendar month, against the budget set in Settings (cache reads count a tenth, as they cost). */
export function usageSummary(): UsageSummary {
  const rows = db
    .prepare(
      `SELECT provider, SUM(input_tokens + output_tokens + cached_tokens / 10) t FROM usage
       WHERE ts >= date('now','start of month') AND provider IN ('claude','gemini') GROUP BY provider`,
    )
    .all() as { provider: string; t: number }[];
  const byProvider: Record<string, number> = {};
  let used = 0;
  for (const r of rows) {
    byProvider[r.provider] = r.t;
    used += r.t;
  }
  return { used, budget: Number(getSetting('token_budget', '400000')), byProvider };
}
