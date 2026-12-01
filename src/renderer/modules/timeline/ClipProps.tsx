/**
 * CapCut-style clip controls: transform rows with a slider, a value field and a ◆ keyframe toggle,
 * fades, volume, and text styling. Dragging a slider previews live; releasing it is one undo step.
 * When a property is animated, changing it at the playhead adds/updates a keyframe there.
 */
import { useRef } from 'react';
import { ChevronLeft, ChevronRight, Diamond, RotateCcw } from 'lucide-react';
import { animated, FONTS, keyframeAt, keyframes, keyTimes, LABELS, propAt, resetProps, setEase, setProp, TEXT_DEFAULT, textStyleOf, toggleKeyframe, type Ease, type Prop, type TextStyle } from '@shared/anim';
import { updateClip, type Clip, type Edl } from '@shared/edl';
import { apply, preview, setPlayhead, setPlaying, useEdl } from '../../lib/edlStore';
import { cx } from '../../ui';

const UNITS: Record<Prop, { min: number; max: number; step: number; show(v: number): number; read(n: number): number; unit: string }> = {
  x: { min: -1, max: 1, step: 0.001, show: (v) => Math.round(v * 1000) / 10, read: (n) => n / 100, unit: '%' },
  y: { min: -1, max: 1, step: 0.001, show: (v) => Math.round(v * 1000) / 10, read: (n) => n / 100, unit: '%' },
  scale: { min: 0.05, max: 4, step: 0.01, show: (v) => Math.round(v * 100), read: (n) => n / 100, unit: '%' },
  rotation: { min: -180, max: 180, step: 1, show: (v) => Math.round(v * 10) / 10, read: (n) => n, unit: '°' },
  opacity: { min: 0, max: 1, step: 0.01, show: (v) => Math.round(v * 100), read: (n) => n / 100, unit: '%' },
  volume: { min: -40, max: 12, step: 0.5, show: (v) => Math.round(v * 10) / 10, read: (n) => n, unit: 'dB' },
};

/** Edit one clip (by id) through a pure function, live (preview) or committed (one undo step). */
const edit = (id: string, fn: (c: Clip) => Clip) => (e: Edl) => {
  const cur = e.clips.find((x) => x.id === id);
  return cur ? updateClip(e, id, fn(cur)) : e;
};

function Section({ title, children, right }: { title: string; children: React.ReactNode; right?: React.ReactNode }) {
  return (
    <div className="space-y-1.5 rounded-[8px] border border-line bg-panel p-2">
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-bold uppercase tracking-wide text-ink-3">{title}</span>
        {right}
      </div>
      {children}
    </div>
  );
}

function PropRow({ c, p, target }: { c: Clip; p: Prop; target?: Clip }) {
  const playhead = useEdl((s) => s.playhead);
  const clip = target ?? c; // volume of a video lives on its linked audio clip
  const inside = playhead >= clip.start - 1e-3 && playhead <= clip.start + clip.duration + 1e-3;
  const rel = Math.max(0, Math.min(clip.duration, playhead - clip.start));
  const u = UNITS[p];
  const v = propAt(clip, p, rel);
  const anim = animated(clip, p);
  const onKey = !!keyframeAt(clip, p, rel);
  const dragging = useRef<number | null>(null);
  const times = keyframes(clip, p).map((k) => clip.start + k.t);
  const prev = [...times].reverse().find((x) => x < playhead - 1e-3);
  const next = times.find((x) => x > playhead + 1e-3);
  const jump = (t?: number) => {
    if (t == null) return;
    setPlaying(false);
    setPlayhead(t);
  };
  const live = (n: number) => preview(edit(clip.id, (x) => setProp(x, p, rel, n)));
  const commit = (n: number) => apply(edit(clip.id, (x) => setProp(x, p, rel, n)), `${LABELS[p]}${anim ? ' keyframe' : ''}`);
  return (
    <div className="grid grid-cols-[74px_1fr_62px_54px] items-center gap-1.5 text-[12px]" data-testid={`prop-${p}`}>
      <span className={cx('truncate', anim ? 'text-gold' : 'text-ink-2')}>{LABELS[p]}</span>
      <input
        type="range"
        min={u.min}
        max={u.max}
        step={u.step}
        value={Math.max(u.min, Math.min(u.max, v))}
        disabled={anim && !inside}
        onChange={(e) => {
          dragging.current = Number(e.target.value);
          live(dragging.current);
        }}
        onPointerUp={() => dragging.current != null && (commit(dragging.current), (dragging.current = null))}
        onKeyUp={() => dragging.current != null && (commit(dragging.current), (dragging.current = null))}
        className="w-full accent-[var(--color-gold,#d4a72c)]"
        aria-label={LABELS[p]}
      />
      <span className="flex items-center gap-0.5">
        <input
          key={`${clip.id}-${p}-${v}`}
          defaultValue={u.show(v)}
          disabled={anim && !inside}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          }}
          onBlur={(e) => {
            const n = Number(e.target.value);
            if (Number.isFinite(n) && n !== u.show(v)) commit(u.read(n));
          }}
          className="field h-6 w-full px-1 text-right font-mono text-[11px]"
          aria-label={`${LABELS[p]} value`}
        />
        <span className="w-3 text-[10px] text-ink-3">{u.unit}</span>
      </span>
      <span className="flex items-center justify-end">
        <button onClick={() => jump(prev)} disabled={prev == null} className="text-ink-3 hover:text-ink disabled:opacity-20" title="Previous keyframe">
          <ChevronLeft size={13} />
        </button>
        <button
          onClick={() => apply(edit(clip.id, (x) => toggleKeyframe(x, p, rel)), onKey ? 'Remove keyframe' : 'Add keyframe')}
          disabled={!inside}
          className={cx('grid h-5 w-5 place-items-center rounded', onKey ? 'text-gold' : anim ? 'text-gold/60 hover:text-gold' : 'text-ink-3 hover:text-ink', !inside && 'opacity-30')}
          title={!inside ? 'Move the playhead over this clip to add keyframes' : onKey ? 'Remove the keyframe here' : 'Add a keyframe here (then move the playhead and change the value to animate)'}
          aria-label={`${LABELS[p]} keyframe`}
        >
          <Diamond size={12} fill={onKey ? 'currentColor' : 'none'} />
        </button>
        <button onClick={() => jump(next)} disabled={next == null} className="text-ink-3 hover:text-ink disabled:opacity-20" title="Next keyframe">
          <ChevronRight size={13} />
        </button>
      </span>
    </div>
  );
}

function FadeRow({ c, partner }: { c: Clip; partner?: Clip }) {
  const max = Math.min(5, c.duration / 2);
  const set = (k: 'fadeIn' | 'fadeOut', n: number) =>
    apply(
      (e) => {
        let r = updateClip(e, c.id, { [k]: n || undefined });
        if (partner) r = updateClip(r, partner.id, { [k]: n || undefined });
        return r;
      },
      k === 'fadeIn' ? 'Fade in' : 'Fade out',
    );
  return (
    <div className="grid grid-cols-2 gap-2 text-[12px] text-ink-2">
      {(['fadeIn', 'fadeOut'] as const).map((k) => (
        <label key={k} className="flex items-center gap-1.5">
          {k === 'fadeIn' ? 'Fade in' : 'Fade out'}
          <input
            type="number"
            min={0}
            max={max}
            step={0.1}
            key={`${c.id}-${k}-${c[k]}`}
            defaultValue={c[k] ?? 0}
            onKeyDown={(e) => e.stopPropagation()}
            onBlur={(e) => {
              const n = Math.max(0, Math.min(max, Number(e.target.value) || 0));
              if (n !== (c[k] ?? 0)) set(k, n);
            }}
            className="field h-6 w-14 px-1 text-right font-mono text-[11px]"
            aria-label={k === 'fadeIn' ? 'Fade in seconds' : 'Fade out seconds'}
          />
          s
        </label>
      ))}
    </div>
  );
}

function EaseRow({ c }: { c: Clip }) {
  const props = (['x', 'y', 'scale', 'rotation', 'opacity', 'volume'] as Prop[]).filter((p) => animated(c, p));
  if (!props.length) return null;
  const cur = keyframes(c, props[0])[0]?.ease ?? 'ease';
  return (
    <label className="flex items-center justify-between gap-2 text-[12px] text-ink-2">
      Keyframe motion
      <select
        value={cur}
        onChange={(e) => apply(edit(c.id, (x) => props.reduce((acc, p) => setEase(acc, p, e.target.value as Ease), x)), 'Keyframe easing')}
        className="field h-7 px-2 text-[12px]"
      >
        <option value="ease">Smooth (ease in/out)</option>
        <option value="linear">Linear</option>
        <option value="hold">Hold (jump)</option>
      </select>
    </label>
  );
}

/** Transform + opacity + fades (+ volume of the linked sound) for a picture or text clip. */
export function TransformSection({ c, partner }: { c: Clip; partner?: Clip }) {
  const n = keyTimes(c).length;
  return (
    <Section
      title={`Transform${n ? ` · ${n} keyframe${n === 1 ? '' : 's'}` : ''}`}
      right={
        <button
          onClick={() => apply(edit(c.id, (x) => ({ ...resetProps(x, ['x', 'y', 'scale', 'rotation', 'opacity']), fadeIn: undefined, fadeOut: undefined })), 'Reset transform')}
          className="flex items-center gap-1 text-[11px] text-ink-3 hover:text-ink"
          title="Reset position, scale, rotation, opacity and fades"
        >
          <RotateCcw size={11} /> Reset
        </button>
      }
    >
      <PropRow c={c} p="x" />
      <PropRow c={c} p="y" />
      <PropRow c={c} p="scale" />
      <PropRow c={c} p="rotation" />
      <PropRow c={c} p="opacity" />
      {partner && <PropRow c={c} p="volume" target={partner} />}
      <FadeRow c={c} partner={partner} />
      <EaseRow c={c} />
      <p className="text-[10px] leading-snug text-ink-3">Drag the box on the video to move, a corner to scale, the dot to rotate. ◆ adds a keyframe at the playhead; change the value somewhere else to animate.</p>
    </Section>
  );
}

export function AudioSection({ c }: { c: Clip }) {
  return (
    <Section title="Audio">
      <PropRow c={c} p="volume" />
      <FadeRow c={c} />
      <EaseRow c={c} />
    </Section>
  );
}

export function TextSection({ c }: { c: Clip }) {
  const st = textStyleOf(c);
  const set = (patch: Partial<TextStyle>, label = 'Text style') => apply(edit(c.id, (x) => ({ ...x, textStyle: { ...(textStyleOf(x) ?? TEXT_DEFAULT), ...patch } })), label);
  return (
    <Section title="Text">
      <textarea
        key={`${c.id}-text`}
        defaultValue={c.text}
        rows={2}
        onKeyDown={(e) => e.stopPropagation()}
        onBlur={(e) => e.target.value !== c.text && apply(edit(c.id, (x) => ({ ...x, text: e.target.value })), 'Edit text')}
        className="field w-full resize-y px-2 py-1 text-[13px]"
        aria-label="Text"
      />
      {!st ? (
        <button onClick={() => set({}, 'Free text')} className="w-full rounded-[6px] border border-dashed border-gold/60 py-1.5 text-[12px] text-gold hover:bg-gold/10">
          Style this text freely (font, colour, outline, position anywhere)
        </button>
      ) : (
        <div className="space-y-1.5 text-[12px] text-ink-2">
          <div className="flex gap-1.5">
            <select value={st.font} onChange={(e) => set({ font: e.target.value })} className="field h-7 flex-1 px-1 text-[12px]" aria-label="Font">
              {FONTS.map((f) => (
                <option key={f}>{f}</option>
              ))}
            </select>
            <input
              type="number"
              min={12}
              max={400}
              key={`${c.id}-size-${st.size}`}
              defaultValue={st.size}
              onKeyDown={(e) => e.stopPropagation()}
              onBlur={(e) => Number(e.target.value) !== st.size && set({ size: Math.max(12, Math.min(400, Number(e.target.value) || st.size)) })}
              className="field h-7 w-16 px-1 text-right font-mono text-[11px]"
              aria-label="Font size"
              title="Size (px)"
            />
          </div>
          <div className="flex items-center gap-2">
            <label className="flex items-center gap-1" title="Text colour">
              Fill <input type="color" value={st.color} onChange={(e) => set({ color: e.target.value })} className="h-6 w-8 bg-transparent" />
            </label>
            <label className="flex items-center gap-1" title="Outline colour">
              Outline <input type="color" value={st.stroke} onChange={(e) => set({ stroke: e.target.value })} className="h-6 w-8 bg-transparent" />
            </label>
            <input
              type="number"
              min={0}
              max={30}
              key={`${c.id}-sw-${st.strokeWidth}`}
              defaultValue={st.strokeWidth}
              onKeyDown={(e) => e.stopPropagation()}
              onBlur={(e) => Number(e.target.value) !== st.strokeWidth && set({ strokeWidth: Math.max(0, Math.min(30, Number(e.target.value) || 0)) })}
              className="field h-6 w-12 px-1 text-right font-mono text-[11px]"
              title="Outline width"
              aria-label="Outline width"
            />
          </div>
          <div className="flex items-center gap-2">
            <label className="flex items-center gap-1">
              <input type="checkbox" checked={!!st.bg} onChange={(e) => set({ bg: e.target.checked ? '#000000' : '' })} /> Background
            </label>
            {st.bg && <input type="color" value={st.bg} onChange={(e) => set({ bg: e.target.value })} className="h-6 w-8 bg-transparent" />}
            <div className="ml-auto flex overflow-hidden rounded-[6px] border border-line">
              {(['left', 'center', 'right'] as const).map((a) => (
                <button key={a} onClick={() => set({ align: a })} className={cx('h-6 px-2 text-[11px]', st.align === a ? 'bg-raised text-gold' : 'text-ink-3')}>
                  {a[0].toUpperCase()}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </Section>
  );
}
