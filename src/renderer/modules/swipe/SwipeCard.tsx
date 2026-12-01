import { useEffect, useMemo, useRef, useState } from 'react';
import type { Swipe } from '@shared/types';
import { SHOT_TYPE_LABEL, ROLE_LABEL } from '@shared/types';
import { formatStatsLine } from '@shared/stats';
import { Button, cx } from '../../ui';
import { PhaseBar, PhaseLegend, ROLE_COLOR } from './PhaseBar';

/** "Swipe Reference" card, laid out like ref 01. */
export function SwipeCard({ swipe }: { swipe: Swipe }) {
  const video = useRef<HTMLVideoElement>(null);
  const [sel, setSel] = useState(0);
  const [t, setT] = useState(0);
  const shots = swipe.shots;
  const stats = swipe.stats;
  const shot = shots[sel];

  useEffect(() => setSel(0), [swipe.id]);

  const select = (i: number, seek = true) => {
    setSel(i);
    if (seek && video.current && shots[i]) {
      video.current.currentTime = shots[i].start + 0.01;
    }
  };

  // Follow playback: the shot under the playhead becomes the selected shot.
  const onTime = () => {
    const ct = video.current?.currentTime ?? 0;
    setT(ct);
    const i = shots.findIndex((s) => ct >= s.start && ct < s.end);
    if (i >= 0 && i !== sel && !video.current?.paused) setSel(i);
  };

  const label = useMemo(
    () => (shot ? `Shot ${shot.index} of ${shots.length}: ${SHOT_TYPE_LABEL[shot.type]}, ${ROLE_LABEL[shot.role].toLowerCase()}, ${shot.duration.toFixed(1)} s` : ''),
    [shot, shots.length],
  );

  return (
    <div className="rounded-[10px] border border-line bg-panel-2 p-4">
      <div className="mb-3 flex items-center gap-3">
        <h3 className="text-[15px] font-semibold">Swipe Reference</h3>
        {swipe.creator && <span className="text-[13px] text-ink-2">{swipe.creator}</span>}
        <div className="flex-1" />
        {swipe.url && (
          <a href={swipe.url} target="_blank" rel="noreferrer" className="btn-dark rounded-[7px] px-3 py-1.5 text-[13px] font-semibold underline underline-offset-2">
            Open Original
          </a>
        )}
      </div>

      <div className="flex gap-4">
        <div className="w-[200px] shrink-0 xl:w-[230px]">
          {swipe.video ? (
            <video
              ref={video}
              src={swipe.video}
              controls
              playsInline
              onTimeUpdate={onTime}
              onSeeked={onTime}
              className="aspect-[9/16] w-full rounded-[8px] bg-black object-cover"
            />
          ) : (
            <div className="grid aspect-[9/16] w-full place-items-center rounded-[8px] bg-black text-ink-3">No video</div>
          )}
        </div>

        <div className="flex min-w-0 flex-1 flex-col gap-3">
          {stats && <p className="text-[14px] font-medium leading-snug">{formatStatsLine(stats)}</p>}
          <p className="text-[13px] text-ink-2">{label}</p>
          {stats && shots.length > 0 && <PhaseBar shots={shots} duration={stats.duration} selected={sel} playhead={t} onSelect={(i) => select(i)} />}
          <div className="grid grid-cols-2 gap-2">
            <Button className="h-11 font-semibold" onClick={() => select(Math.max(0, sel - 1))} disabled={sel <= 0}>
              Previous Shot
            </Button>
            <Button className="h-11 font-semibold" onClick={() => select(Math.min(shots.length - 1, sel + 1))} disabled={sel >= shots.length - 1}>
              Next Shot
            </Button>
          </div>
          <PhaseLegend />

          {shot && (
            <div className="mt-1 grid grid-cols-[64px_1fr] gap-3 rounded-[8px] border border-line bg-panel p-2.5">
              {shot.keyframe && <img src={shot.keyframe} alt="" className="aspect-[9/16] w-16 rounded-[5px] object-cover" />}
              <div className="min-w-0 space-y-1 text-[12px]">
                <div className="flex items-center gap-2">
                  <span className="rounded-[4px] px-1.5 py-0.5 text-[10px] font-bold uppercase text-black" style={{ background: ROLE_COLOR[shot.role] }}>
                    {ROLE_LABEL[shot.role]}
                  </span>
                  <span className="font-mono text-ink-3">
                    {shot.start.toFixed(2)}–{shot.end.toFixed(2)} s
                  </span>
                </div>
                <p className="text-ink">{shot.words ? `“${shot.words}”` : <span className="text-ink-3">No speech</span>}</p>
                {shot.onscreen_text && <p className="text-ink-2">On screen: {shot.onscreen_text}</p>}
                {shot.notes && <p className="text-ink-3">{shot.notes}</p>}
              </div>
            </div>
          )}
        </div>
      </div>

      <ShotList swipe={swipe} selected={sel} onSelect={select} />
    </div>
  );
}

function ShotList({ swipe, selected, onSelect }: { swipe: Swipe; selected: number; onSelect(i: number): void }) {
  const kinds = [...new Set(swipe.shots.map((s) => SHOT_TYPE_LABEL[s.type]))];
  return (
    <div className="mt-4 border-t border-line pt-3">
      <p className="mb-2 text-[12px] text-ink-2">
        <span className="font-semibold text-ink">Shot list: {swipe.shots.length} shots</span>
        {kinds.length > 0 && `, ${kinds.join(', ')}`}
        {swipe.meta.classifier && <span className="text-ink-3"> · labelled by {swipe.meta.classifier}</span>}
      </p>
      <div className="flex gap-1.5 overflow-x-auto pb-1">
        {swipe.shots.map((s, i) => (
          <button
            key={s.index}
            onClick={() => onSelect(i)}
            className={cx('w-[58px] shrink-0 rounded-[6px] border p-0.5 text-left', i === selected ? 'border-gold' : 'border-transparent hover:border-line')}
          >
            {s.keyframe ? (
              <img src={s.keyframe} alt="" className="aspect-[9/16] w-full rounded-[4px] object-cover" />
            ) : (
              <div className="aspect-[9/16] w-full rounded-[4px] bg-black" />
            )}
            <div className="mt-0.5 h-1 rounded-full" style={{ background: ROLE_COLOR[s.role] }} />
            <div className="mt-0.5 font-mono text-[10px] text-ink-3">
              {s.index} · {s.duration.toFixed(1)}s
            </div>
          </button>
        ))}
      </div>
    </div>
  );
}
