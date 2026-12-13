import { useEffect, useMemo, useState } from 'react';
import { Eye, Scissors, X } from 'lucide-react';
import { cleanupEdl, type CleanupOptions, type SourceInfo } from '@shared/cleanup';
import { newId } from '@shared/edl';
import { apply, cancelPreview, preview, useEdl } from '../../lib/edlStore';
import { Button, cx } from '../../ui';

const fmt = (t: number) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;

/** Clean-up proposal: options change the cut live; optional preview on the timeline; Apply = one undo step. */
export function CleanupCard({
  title,
  sources,
  wordsSource,
  notes,
  initial,
  onClose,
  onApplied,
}: {
  title: string;
  sources: Record<string, SourceInfo>;
  wordsSource: string;
  notes: string[];
  initial: CleanupOptions;
  onClose(): void;
  /** After applying: what was done. */
  onApplied?(summary: string): void;
}) {
  const hasWords = Object.values(sources).some((s) => s.words.length);
  const [o, setO] = useState<CleanupOptions>(() => (hasWords ? initial : { ...initial, fillers: false, speechOnly: false, captions: false }));
  const [show, setShow] = useState(false);
  const edl = useEdl((s) => s.edl);
  const map = useMemo(() => new Map(Object.entries(sources)), [sources]);
  const result = useMemo(() => (edl ? cleanupEdl(edl, map, o) : null), [edl, map, o]);

  useEffect(() => {
    if (show) preview((e) => cleanupEdl(e, map, o).edl);
    else cancelPreview();
  }, [show, o, map]);
  useEffect(() => () => cancelPreview(), []);

  const close = () => {
    cancelPreview();
    onClose();
  };
  const doApply = () => {
    if (!result) return;
    const r = result.report;
    apply((e) => {
      const { edl: next } = cleanupEdl(e, map, o);
      return {
        ...next,
        decisions: [
          ...e.decisions,
          {
            id: newId(),
            by: 'claude' as const,
            summary: `Clean-up: ${fmt(r.before)} → ${fmt(r.after)} · ${r.cuts} cuts (${r.silences} pauses, ${r.fillers} fillers)${r.captions ? ` · ${r.captions} captions` : ''}`,
            clipIds: [],
            at: new Date().toISOString(),
          },
        ],
      };
    }, 'Clean-up');
    onApplied?.(`${fmt(r.before)} → ${fmt(r.after)} · ${r.cuts} cuts (${r.silences} pauses, ${r.fillers} fillers)${r.captions ? ` · ${r.captions} captions` : ''}`);
    onClose();
  };

  const r = result?.report;
  const saved = r ? r.before - r.after : 0;
  const nothing = !!r && r.cuts === 0 && r.captions === 0;
  const opt = (k: keyof CleanupOptions, label: string, hint: string, needsWords = false) => (
    <label className={cx('flex cursor-pointer items-center gap-1.5 rounded-[5px] px-1.5 py-1 hover:bg-panel', needsWords && !hasWords && 'cursor-not-allowed opacity-50')} title={hint}>
      <input type="checkbox" disabled={needsWords && !hasWords} checked={!!o[k]} onChange={(e) => setO({ ...o, [k]: e.target.checked })} />
      <span className="font-semibold text-ink">{label}</span>
    </label>
  );

  return (
    <div className="space-y-2 rounded-[8px] border border-gold/50 bg-gold/5 p-2.5 text-[12px]" data-testid="cleanup-card">
      <div className="flex items-start gap-2">
        <Scissors size={15} className="mt-0.5 shrink-0 text-gold" />
        <div className="flex-1">
          <div className="text-[13px] font-semibold text-ink">{title}</div>
          <div className="mt-0.5 text-ink-3">Main video (V1 + its sound) · transcript: {wordsSource}</div>
        </div>
        <button onClick={close} className="text-ink-3 hover:text-ink" title="Discard">
          <X size={15} />
        </button>
      </div>
      {notes.map((n, i) => (
        <p key={i} className="rounded-[5px] bg-panel px-2 py-1 text-gold">
          {n}
        </p>
      ))}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {opt('silences', 'Cut dead air', 'Where the audio goes quiet. Keeps action that makes sound.')}
        {opt('fillers', 'Cut um / uh', 'Filler words, from the transcript.', true)}
        {opt('speechOnly', 'Only keep talking', 'Cuts every pause between sentences (talking head).', true)}
        {opt('captions', 'Add captions', 'Word captions on T1, on the new timing.', true)}
        <label className="flex min-w-[220px] flex-1 items-center gap-2 px-1.5">
          <span className="whitespace-nowrap text-ink-2">Leave pauses under</span>
          <input
            type="range"
            min={0.3}
            max={2}
            step={0.1}
            value={o.maxPause}
            onChange={(e) => setO({ ...o, maxPause: +e.target.value })}
            className="flex-1 accent-[var(--gold,#d4a72c)]"
            aria-label="Pause to keep"
          />
          <span className="w-10 text-right font-mono text-gold">{o.maxPause.toFixed(1)} s</span>
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {r && (
          <div className="flex flex-1 items-center gap-3 rounded-[6px] bg-panel px-2 py-1.5" data-testid="cleanup-report">
            <span className="font-mono text-[13px] text-ink">
              {fmt(r.before)} → <b className="text-gold">{fmt(r.after)}</b>
            </span>
            <span className="text-ink-2">
              {nothing
                ? 'Nothing to cut with these settings.'
                : `${r.cuts} cut${r.cuts === 1 ? '' : 's'} · −${saved.toFixed(1)} s · ${r.silences} pause${r.silences === 1 ? '' : 's'}, ${r.fillers} filler${r.fillers === 1 ? '' : 's'}${r.captions ? ` · ${r.captions} captions` : ''}`}
            </span>
          </div>
        )}
        <Button size="sm" onClick={() => setShow(!show)} className={cx(show && 'border-gold text-gold')} title="Show the cut on the timeline (play it) before applying">
          <Eye size={13} /> {show ? 'Previewing' : 'Preview'}
        </Button>
        <Button size="sm" onClick={close}>
          Cancel
        </Button>
        <Button size="sm" variant="gold" disabled={!r || nothing} onClick={doApply}>
          Apply clean-up
        </Button>
      </div>
    </div>
  );
}
