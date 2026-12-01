import { useMemo } from 'react';
import type { PlannedShot } from '@shared/types';
import { ROLE_LABEL, SLOT_LABEL } from '@shared/types';
import { parseSections } from '@shared/script';
import { cx } from '../../ui';
import { ROLE_COLOR } from '../swipe/PhaseBar';

/**
 * Per-shot word budgets: how many words each "## Shot N" section has against what the swipe's
 * pacing allows. Click a row to jump to that section.
 */
export function ShotPlan({ plan, body, wpm, summary, onJump }: { plan: PlannedShot[]; body: string; wpm: number; summary: string; onJump(i: number): void }) {
  const words = useMemo(() => {
    const m = new Map<number, number>();
    for (const s of parseSections(body)) if (s.shotIndex != null) m.set(s.shotIndex, (m.get(s.shotIndex) ?? 0) + s.words);
    return m;
  }, [body]);
  const total = plan.reduce((a, p) => a + p.duration, 0);

  return (
    <div className="rounded-[10px] border border-line bg-panel-2 p-3">
      <div className="mb-2 flex items-baseline justify-between gap-2">
        <span className="text-[13px] font-semibold">{summary}</span>
        <span className="text-[11px] text-ink-3">words vs budget · {Math.round(total)} s target</span>
      </div>
      {/* Mini phase bar */}
      <div className="mb-2 flex h-2 overflow-hidden rounded-[2px]">
        {plan.map((p) => (
          <div key={p.index} style={{ width: `${(p.duration / total) * 100}%`, background: ROLE_COLOR[p.role], boxShadow: 'inset 1px 0 0 rgba(15,18,22,.8)' }} />
        ))}
      </div>
      <div className="space-y-0.5">
        {plan.map((p) => {
          const w = words.get(p.index) ?? 0;
          const b = p.word_budget;
          const ratio = b ? w / b : w ? 2 : 1;
          const state = !b ? (w ? 'over' : 'ok') : ratio > 1.4 ? 'over' : ratio > 1.2 ? 'warn' : ratio < 0.6 ? 'under' : 'ok';
          const spoken = (w / wpm) * 60;
          return (
            <button
              key={p.index}
              onClick={() => onJump(p.index)}
              className="grid w-full grid-cols-[34px_minmax(0,1fr)_92px] items-center gap-2 rounded-[6px] px-1.5 py-1 text-left hover:bg-raised"
              title={[p.visual && `Visual: ${p.visual}`, p.on_screen_text && `On screen: ${p.on_screen_text}`, `Spoken ≈ ${spoken.toFixed(1)} s at ${wpm} wpm`]
                .filter(Boolean)
                .join('\n')}
            >
              <span className="flex items-center gap-1 font-mono text-[11px] text-ink-2">
                <span className="h-3 w-1 rounded-full" style={{ background: ROLE_COLOR[p.role] }} />
                {p.index}
              </span>
              <span className="min-w-0 truncate text-[12px]">
                <span className="text-ink">{SLOT_LABEL[p.slot]}</span>
                <span className="text-ink-3">
                  {' '}
                  · {ROLE_LABEL[p.role].toLowerCase()} · {p.duration.toFixed(1)} s{p.visual ? ` · ${p.visual}` : ''}
                </span>
              </span>
              <span className="flex items-center gap-1.5">
                <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-raised">
                  <span
                    className={cx(
                      'block h-full rounded-full',
                      state === 'ok' && 'bg-payoff',
                      state === 'warn' && 'bg-gold',
                      state === 'under' && 'bg-setup',
                      state === 'over' && 'bg-rec',
                    )}
                    style={{ width: `${Math.min(100, b ? ratio * 100 : w ? 100 : 0)}%` }}
                  />
                </span>
                <span className={cx('w-[38px] text-right font-mono text-[11px]', state === 'over' ? 'text-rec' : 'text-ink-2')}>
                  {w}/{b}
                </span>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
