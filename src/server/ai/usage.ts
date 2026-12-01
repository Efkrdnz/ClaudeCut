import { db, getSetting } from '../db';
import type { UsageSummary } from '../../shared/types';

export function recordUsage(u: {
  provider: 'claude' | 'gemini';
  model?: string;
  task: string;
  input: number;
  output: number;
  cost?: number;
}) {
  db.prepare('INSERT INTO usage (provider,model,task,input_tokens,output_tokens,cost_usd) VALUES (?,?,?,?,?,?)').run(
    u.provider,
    u.model ?? null,
    u.task,
    u.input,
    u.output,
    u.cost ?? 0,
  );
}

/** Tokens used this calendar month, against the budget set in Settings. */
export function usageSummary(): UsageSummary {
  const rows = db
    .prepare(
      `SELECT provider, SUM(input_tokens + output_tokens) t FROM usage
       WHERE ts >= date('now','start of month') GROUP BY provider`,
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
