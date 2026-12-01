import type { Shot, ShotRole } from '@shared/types';
import { ROLE_LABEL, SHOT_TYPE_LABEL } from '@shared/types';

export const ROLE_COLOR: Record<ShotRole, string> = {
  hook: 'var(--color-hook)',
  setup: 'var(--color-setup)',
  payoff: 'var(--color-payoff)',
  cta: 'var(--color-cta)',
};

/**
 * Segmented phase bar (ref 01): width ∝ shot duration, colour = role, thin dark tick at each cut.
 * Click a segment to select/seek; arrow keys step shots.
 */
export function PhaseBar({
  shots,
  duration,
  selected,
  playhead,
  onSelect,
}: {
  shots: Shot[];
  duration: number;
  selected: number; // 0-based
  playhead?: number; // seconds
  onSelect(i: number): void;
}) {
  return (
    <div
      role="listbox"
      tabIndex={0}
      aria-label="Shot timeline"
      onKeyDown={(e) => {
        if (e.key === 'ArrowRight') onSelect(Math.min(shots.length - 1, selected + 1));
        if (e.key === 'ArrowLeft') onSelect(Math.max(0, selected - 1));
      }}
      className="relative flex h-[46px] w-full cursor-pointer overflow-hidden rounded-[3px] outline-none ring-gold/60 focus-visible:ring-2"
    >
      {shots.map((s, i) => (
        <div
          key={s.index}
          role="option"
          aria-selected={i === selected}
          title={`Shot ${s.index}: ${SHOT_TYPE_LABEL[s.type]}, ${ROLE_LABEL[s.role].toLowerCase()}, ${s.duration.toFixed(1)} s`}
          onClick={() => onSelect(i)}
          className="relative h-full transition-[filter] hover:brightness-110"
          style={{
            width: `${(s.duration / duration) * 100}%`,
            background: ROLE_COLOR[s.role],
            boxShadow: i > 0 ? 'inset 1.5px 0 0 rgba(15,18,22,0.85)' : undefined,
            filter: i === selected ? 'brightness(1.25) saturate(0.85)' : undefined,
          }}
        >
          {i === selected && <div className="absolute inset-0 bg-white/15 ring-2 ring-inset ring-white/70" />}
        </div>
      ))}
      {playhead != null && duration > 0 && (
        <div className="pointer-events-none absolute inset-y-0 w-0.5 bg-white shadow-[0_0_4px_rgba(0,0,0,0.8)]" style={{ left: `${(playhead / duration) * 100}%` }} />
      )}
    </div>
  );
}

export function PhaseLegend() {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-ink-2">
      {(Object.keys(ROLE_LABEL) as ShotRole[]).map((r) => (
        <span key={r} className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-[2px]" style={{ background: ROLE_COLOR[r] }} />
          {ROLE_LABEL[r]}
        </span>
      ))}
    </div>
  );
}
