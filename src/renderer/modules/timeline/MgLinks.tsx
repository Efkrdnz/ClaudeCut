/**
 * Links between a motion graphic and the rest of the timeline (Inspector → Motion graphic → Links):
 * react to the music, follow something in the footage, count up at markers / beats.
 * Times are stored in TIMELINE seconds, so they stay on the beat / the footage; Refresh re-reads them
 * after the clip or the music moved.
 */
import { useEffect, useRef, useState } from 'react';
import type { Job } from '@shared/types';
import { clipEnd, type Clip } from '@shared/edl';
import { MG_BEAT_TYPES, type Mg } from '@shared/mg';
import { api } from '../../lib/api';
import { useJob } from '../../lib/useJob';
import { apply, preview, useEdl } from '../../lib/edlStore';
import { setRegion, startDrawing, stopDrawing, useFxUi } from '../../lib/fxUi';
import { editMg } from './Graphics';
import { cx } from '../../ui';

type Ev = 'beat' | 'downbeat' | 'hit' | 'drop';
const EV_LABEL: Record<Ev, string> = { beat: 'Every beat', downbeat: 'Every bar', hit: 'Hits', drop: 'Drops' };
const SRC_EV: Record<'beats' | 'downbeats' | 'hits', Ev> = { beats: 'beat', downbeats: 'downbeat', hits: 'hit' };
const r3 = (t: number) => +t.toFixed(3);

/** Run a server job and hand back its result (one at a time). */
function useRun<T>(onDone: (r: T) => void) {
  const [started, setStarted] = useState<Job | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const job = useJob(started);
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    if (job?.status === 'done') (done.current(job.result as T), setStarted(null));
    if (job?.status === 'error') (setErr(job.error ?? 'That didn’t work'), setStarted(null));
  }, [job?.status]); // eslint-disable-line react-hooks/exhaustive-deps
  const run = async (start: () => Promise<{ job: Job }>) => {
    setErr(null);
    try {
      setStarted((await start()).job);
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  return { run, busy: !!started, step: job?.status === 'running' ? job.step : undefined, err, setErr };
}

export function MgLinks({ c }: { c: Clip }) {
  const mg = c.mg!;
  const link = mg.link ?? {};
  const set = (fn: (m: Mg) => Mg, label: string) => apply(editMg(c.id, fn), label);
  const from = c.start;
  const to = clipEnd(c);
  const counters = mg.layers.map((l, i) => ({ l, i })).filter(({ l }) => l.count);

  // ── beat ──
  const [beatType, setBeatType] = useState<(typeof MG_BEAT_TYPES)[number]>(link.beat?.type ?? 'pulse');
  // the job result doesn't carry the event: remember the last one asked
  const lastEv = useRef<Ev>('beat');
  const beat = useRun<{ times: number[]; bpm: number | null; notes: string[] }>((r) => {
    if (!r.times.length) return beat.setErr(r.notes[0] ?? 'No music found under this graphic.');
    set((m) => ({ ...m, link: { ...m.link, beat: { event: lastEv.current, type: m.link?.beat?.type ?? beatType, amount: m.link?.beat?.amount ?? 0.12, times: r.times.map(r3), bpm: r.bpm } } }), 'Graphic reacts to the music');
  });
  const askBeats = (ev: Ev) => {
    lastEv.current = ev;
    void beat.run(() => api.audioEvents({ edl: useEdl.getState().live, event: ev, from, to }));
  };

  // ── counter steps ──
  const [countLayer, setCountLayer] = useState<number | null>(null);
  const counts = useRun<{ times: number[]; notes: string[] }>((r) => {
    const li = countLayer;
    if (li == null) return;
    if (!r.times.length) return counts.setErr(r.notes[0] ?? 'Nothing found under this graphic.');
    setAt(li, r.times, countSrc.current);
  });
  const countSrc = useRef<'markers' | 'beats' | 'downbeats' | 'hits'>('markers');
  const setAt = (li: number, times: number[], source: typeof countSrc.current) =>
    set((m) => ({ ...m, layers: m.layers.map((l, i) => (i === li && l.count ? { ...l, count: { ...l.count, at: times.map(r3), source } } : l)) }), 'Counter steps');
  const stepCounter = (li: number, source: typeof countSrc.current | 'off') => {
    counts.setErr(null);
    if (source === 'off') return set((m) => ({ ...m, layers: m.layers.map((l, i) => (i === li && l.count ? { ...l, count: { ...l.count, at: undefined, source: undefined } } : l)) }), 'Counter counts smoothly');
    countSrc.current = source;
    setCountLayer(li);
    if (source === 'markers') {
      const e = useEdl.getState().live!;
      const ts = e.markers.map((k) => k.t).filter((t) => t >= from - 1e-3 && t <= to + 1e-3);
      if (!ts.length) return counts.setErr('No markers under this graphic: press M on the timeline to add some.');
      return setAt(li, ts, 'markers');
    }
    void counts.run(() => api.audioEvents({ edl: useEdl.getState().live, event: SRC_EV[source], from, to }));
  };

  // ── follow ──
  const [waiting, setWaiting] = useState(false);
  const [followScale, setFollowScale] = useState(link.follow?.scale ?? false);
  const at = useRef(0);
  const follow = useRun<{ keys: { t: number; x: number; y: number; s: number }[]; clip: string }>((r) =>
    set((m) => ({ ...m, link: { ...m.link, follow: { keys: r.keys, scale: followScale, what: r.clip, ref: r3(at.current) } } }), 'Graphic follows something'),
  );
  const region = useFxUi((s) => s.region);
  const drawing = useFxUi((s) => s.drawing);
  useEffect(() => {
    if (!waiting) return;
    if (region) {
      setWaiting(false);
      const box = region;
      setRegion(null);
      void follow.run(() => api.mgFollow({ edl: useEdl.getState().live, from, to, at: at.current, box }));
    } else if (!drawing) setWaiting(false); // cancelled
  }, [region, drawing, waiting]); // eslint-disable-line react-hooks/exhaustive-deps
  const startFollow = () => {
    const ph = useEdl.getState().playhead;
    at.current = Math.min(to - 0.05, Math.max(from, ph));
    follow.setErr(null);
    setRegion(null);
    setWaiting(true);
    startDrawing('Drag a box around what the graphic should follow');
  };

  const row = 'flex items-center gap-1.5 text-[11px] text-ink-2';
  const sel = 'field h-6 px-1 text-[11px]';
  return (
    <div className="space-y-1.5 border-t border-line pt-1.5" data-testid="mg-links">
      <div className="text-[10px] font-semibold uppercase tracking-wide text-ink-3">Links</div>

      {/* music */}
      <div className={row}>
        <span className="w-14 shrink-0">Music</span>
        <select
          className={cx(sel, 'flex-1')}
          value={beat.busy ? lastEv.current : (link.beat?.event ?? 'off')}
          disabled={beat.busy}
          onChange={(e) => {
            const v = e.target.value as Ev | 'off';
            if (v === 'off') return set((m) => ({ ...m, link: { ...m.link, beat: undefined } }), 'Graphic ignores the music');
            askBeats(v);
          }}
          data-testid="mg-beat-event"
          aria-label="React to the music"
        >
          <option value="off">Off</option>
          {(Object.keys(EV_LABEL) as Ev[]).map((k) => (
            <option key={k} value={k}>
              {EV_LABEL[k]}
            </option>
          ))}
        </select>
        <select
          className={sel}
          value={link.beat?.type ?? beatType}
          onChange={(e) => {
            const v = e.target.value as (typeof MG_BEAT_TYPES)[number];
            setBeatType(v);
            if (link.beat) set((m) => ({ ...m, link: { ...m.link, beat: { ...m.link!.beat!, type: v } } }), 'Beat reaction');
          }}
          aria-label="How it reacts"
          data-testid="mg-beat-type"
        >
          {MG_BEAT_TYPES.map((k) => (
            <option key={k} value={k}>
              {k}
            </option>
          ))}
        </select>
      </div>
      {beat.busy && <p className="text-[10px] text-ink-3">{beat.step ?? 'Listening to the music'}…</p>}
      {link.beat && !beat.busy && (
        <div className={row}>
          <span className="w-14 shrink-0">Strength</span>
          <input
            type="range"
            min={0.02}
            max={0.6}
            step={0.01}
            value={link.beat.amount}
            onChange={(e) => preview(editMg(c.id, (m) => ({ ...m, link: { ...m.link, beat: { ...m.link!.beat!, amount: +e.target.value } } })))}
            onPointerUp={(e) => set((m) => ({ ...m, link: { ...m.link, beat: { ...m.link!.beat!, amount: +(e.target as HTMLInputElement).value } } }), 'Beat strength')}
            className="flex-1 accent-gold"
            aria-label="Beat strength"
          />
          <span className="whitespace-nowrap text-[10px] text-ink-3" data-testid="mg-beat-info">
            {link.beat.times.filter((t) => t >= from && t < to).length} hits{link.beat.bpm ? ` · ${Math.round(link.beat.bpm)} BPM` : ''}
          </span>
          <button onClick={() => askBeats(link.beat!.event)} className="text-ink-3 hover:text-ink" title="Read the music again (after moving the graphic or the song)">
            ↻
          </button>
        </div>
      )}
      {beat.err && <p className="text-[11px] text-rec">{beat.err}</p>}

      {/* follow */}
      <div className={row}>
        <span className="w-14 shrink-0">Follow</span>
        {link.follow ? (
          <>
            <span className="flex-1 truncate text-payoff" data-testid="mg-follow-on">
              Following{link.follow.what ? ` in ${link.follow.what}` : ''} ✓
            </span>
            <button onClick={startFollow} disabled={follow.busy} className="text-ink-3 hover:text-ink" title="Draw a new box">
              ↻
            </button>
            <button onClick={() => set((m) => ({ ...m, link: { ...m.link, follow: undefined } }), 'Stop following')} className="text-ink-3 hover:text-rec" title="Stop following" data-testid="mg-follow-stop">
              ✕
            </button>
          </>
        ) : (
          <button onClick={startFollow} disabled={follow.busy || waiting} className="h-6 flex-1 rounded-[6px] bg-raised text-[11px] text-ink-2 hover:text-ink disabled:opacity-50" data-testid="mg-follow">
            {follow.busy ? `${follow.step ?? 'Tracking'}…` : waiting ? 'Drag a box on the preview…' : 'Follow something'}
          </button>
        )}
      </div>
      {link.follow && follow.busy && <p className="text-[10px] text-ink-3">{follow.step ?? 'Tracking'}…</p>}
      {waiting && (
        <button onClick={() => (stopDrawing(), setWaiting(false))} className="text-[10px] text-ink-3 underline">
          cancel
        </button>
      )}
      <label className={cx(row, 'pl-[62px]')}>
        <input
          type="checkbox"
          checked={link.follow?.scale ?? followScale}
          onChange={(e) => {
            setFollowScale(e.target.checked);
            if (link.follow) set((m) => ({ ...m, link: { ...m.link, follow: { ...m.link!.follow!, scale: e.target.checked } } }), 'Follow size');
          }}
          className="accent-gold"
        />
        also grows and shrinks with it
      </label>
      {follow.err && <p className="text-[11px] text-rec">{follow.err}</p>}

      {/* counters */}
      {counters.map(({ l, i }) => (
        <div key={l.id} className={row}>
          <span className="w-14 shrink-0 truncate" title={l.name ?? l.text}>
            Count
          </span>
          <select
            className={cx(sel, 'flex-1')}
            value={l.count!.at?.length ? (l.count!.source ?? 'markers') : 'off'}
            disabled={counts.busy}
            onChange={(e) => stepCounter(i, e.target.value as 'off')}
            data-testid={`mg-count-${l.id}`}
            aria-label="What the counter counts"
          >
            <option value="off">Smoothly ({l.count!.from} → {l.count!.to})</option>
            <option value="markers">+{l.count!.by ?? 1} at each marker</option>
            <option value="beats">+{l.count!.by ?? 1} on each beat</option>
            <option value="downbeats">+{l.count!.by ?? 1} on each bar</option>
            <option value="hits">+{l.count!.by ?? 1} on each hit</option>
          </select>
          {!!l.count!.at?.length && (
            <>
              <span className="text-[10px] text-ink-3">{l.count!.at.filter((t) => t >= from && t < to).length}×</span>
              <button onClick={() => stepCounter(i, l.count!.source ?? 'markers')} className="text-ink-3 hover:text-ink" title="Read the markers / music again">
                ↻
              </button>
            </>
          )}
        </div>
      ))}
      {counts.busy && <p className="text-[10px] text-ink-3">{counts.step ?? 'Listening to the music'}…</p>}
      {counts.err && <p className="text-[11px] text-rec">{counts.err}</p>}
    </div>
  );
}
