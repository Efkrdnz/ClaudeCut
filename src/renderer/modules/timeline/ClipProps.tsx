/**
 * CapCut-style clip controls: transform rows with a slider, a value field and a ◆ keyframe toggle,
 * fades, volume, and text styling. Dragging a slider previews live; releasing it is one undo step.
 * When a property is animated, changing it at the playhead adds/updates a keyframe there.
 */
import { useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Diamond, RotateCcw } from 'lucide-react';
import { animated, FONTS, keyframeAt, keyframes, keyTimes, LABELS, propAt, resetProps, setEase, setProp, TEXT_DEFAULT, textStyleOf, toggleKeyframe, type Ease, type Prop, type TextStyle } from '@shared/anim';
import { cropOf, isCropped, pictureFit, setSpeed, updateClip, type Clip, type Edl } from '@shared/edl';
import { startCrop, stopCrop, useCropUi } from '../../lib/fxUi';
import { mediaSize } from './Preview';
import { prevOnLane, TRANSITIONS, type TransType } from '@shared/transitions';
import { COLOR_INFO, COLOR_KEYS, COLOR_PRESETS, isNeutral, type ColorAdjust, type ColorKey } from '@shared/color';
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
  const live = useEdl((s) => s.live)!;
  const prev = prevOnLane(live, c);
  const linkedV = c.linkId ? live.clips.find((x) => x.linkId === c.linkId && (x.lane === 'V1' || x.lane === 'V2')) : undefined;
  const xf = c.transIn?.duration ?? 0;
  return (
    <Section title="Audio">
      <PropRow c={c} p="volume" />
      <FadeRow c={c} />
      <EaseRow c={c} />
      {prev && (
        <div className="flex flex-wrap items-center gap-1 text-[12px] text-ink-2" data-testid="crossfade">
          <span className="mr-1">Crossfade from previous</span>
          {[0, 0.3, 0.5, 1, 2].map((d) => (
            <button
              key={d}
              onClick={() => apply(edit(c.id, (x) => ({ ...x, transIn: d ? { type: 'dissolve', duration: d } : undefined })), d ? `Crossfade ${d} s` : 'No crossfade')}
              className={cx('h-6 rounded-[6px] px-2 font-mono text-[11px]', xf === d ? 'bg-gold font-semibold text-black' : 'bg-raised text-ink-2 hover:text-ink')}
            >
              {d ? `${d}s` : 'off'}
            </button>
          ))}
        </div>
      )}
      {!xf && linkedV?.transIn && <p className="text-[10px] text-ink-3">Crossfades with its video’s transition.</p>}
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
            <FontPicker value={st.font} onChange={(font) => set({ font })} />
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

/** Font list where every name is drawn in its own font. */
function FontPicker({ value, onChange }: { value: string; onChange(f: string): void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative flex-1">
      <button onClick={() => setOpen(!open)} className="field flex h-7 w-full items-center justify-between px-2 text-left text-[13px]" style={{ fontFamily: `"${value}"` }} aria-label="Font">
        <span className="truncate">{value}</span>
        <span className="text-[10px] text-ink-3">▾</span>
      </button>
      {open && (
        <div className="absolute left-0 right-0 top-8 z-30 max-h-[260px] overflow-y-auto rounded-[8px] border border-line bg-panel p-1 shadow-2xl" onMouseLeave={() => setOpen(false)}>
          {FONTS.map((f) => (
            <button
              key={f}
              onClick={() => {
                onChange(f);
                setOpen(false);
              }}
              className={cx('block w-full truncate rounded-[5px] px-2 py-1 text-left text-[16px] hover:bg-raised', f === value && 'bg-raised text-gold')}
              style={{ fontFamily: `"${f}"` }}
            >
              {f}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

const SPEEDS = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 5];
/** Speed: same footage, faster or slower; the clip gets shorter/longer and later clips move with it. */
export function SpeedSection({ c }: { c: Clip }) {
  const v = c.speed ?? 1;
  const set = (n: number) => n !== v && apply((e) => setSpeed(e, c.id, n), `Speed ${n}×`);
  return (
    <Section title={`Speed · ${v}×`}>
      <div className="flex flex-wrap gap-1">
        {SPEEDS.map((n) => (
          <button key={n} onClick={() => set(n)} className={cx('h-6 rounded-[6px] px-2 font-mono text-[11px]', n === v ? 'bg-gold font-semibold text-black' : 'bg-raised text-ink-2 hover:text-ink')}>
            {n}×
          </button>
        ))}
        <input
          type="number"
          min={0.1}
          max={16}
          step={0.05}
          key={`${c.id}-speed-${v}`}
          defaultValue={v}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          }}
          onBlur={(e) => {
            const n = Number(e.target.value);
            if (Number.isFinite(n) && n > 0) set(Math.max(0.1, Math.min(16, n)));
          }}
          className="field h-6 w-16 px-1 text-right font-mono text-[11px]"
          aria-label="Custom speed"
          title="Custom speed (0.1–16×)"
        />
      </div>
      <p className="text-[10px] text-ink-3">Sound keeps its pitch. Clips after it on the same track move to close or open the gap.</p>
    </Section>
  );
}

/** Transition into this clip from the one before it on the same track (centred on the cut). */
export function TransitionSection({ c }: { c: Clip }) {
  const live = useEdl((s) => s.live)!;
  const prev = prevOnLane(live, c);
  const cur = c.transIn as { type: TransType; duration: number } | undefined;
  const set = (t: { type: TransType; duration: number } | undefined, label: string) => apply(edit(c.id, (x) => ({ ...x, transIn: t })), label);
  const dur = cur?.duration ?? 0.5;
  const allCuts = (t: { type: TransType; duration: number } | undefined) =>
    apply((e) => ({ ...e, clips: e.clips.map((x) => (x.lane === c.lane && prevOnLane(e, x) ? { ...x, transIn: t } : x)) }), t ? 'Transition on every cut' : 'Remove all transitions');
  return (
    <Section title={`Transition in${cur ? ` · ${TRANSITIONS.find((x) => x.id === cur.type)?.label ?? cur.type}` : ''}`}>
      {!prev && <p className="text-[11px] text-ink-3">No clip right before this one on {c.lane}: only the dips work here (fade in from black / white).</p>}
      <div className="grid grid-cols-3 gap-1">
        <button onClick={() => set(undefined, 'Remove transition')} className={cx('h-7 rounded-[6px] text-[11px]', !cur ? 'bg-gold font-semibold text-black' : 'bg-raised text-ink-2 hover:text-ink')}>
          None
        </button>
        {TRANSITIONS.map((t) => (
          <button
            key={t.id}
            onClick={() => set({ type: t.id, duration: dur }, `Transition: ${t.label}`)}
            className={cx('h-7 truncate rounded-[6px] px-1 text-[11px]', cur?.type === t.id ? 'bg-gold font-semibold text-black' : 'bg-raised text-ink-2 hover:text-ink')}
            title={t.label}
          >
            {t.label}
          </button>
        ))}
      </div>
      {cur && (
        <label className="flex items-center gap-2 text-[12px] text-ink-2">
          Length
          <input
            type="range"
            min={0.2}
            max={2}
            step={0.1}
            value={dur}
            onChange={(e) => preview(edit(c.id, (x) => ({ ...x, transIn: { ...cur, duration: Number(e.target.value) } })))}
            onPointerUp={(e) => set({ ...cur, duration: Number((e.target as HTMLInputElement).value) }, 'Transition length')}
            className="flex-1 accent-[var(--color-gold,#d4a72c)]"
            aria-label="Transition length"
          />
          <span className="w-10 text-right font-mono text-gold">{dur.toFixed(1)} s</span>
        </label>
      )}
      <div className="flex gap-2 text-[11px]">
        <button disabled={!cur} onClick={() => allCuts(cur as { type: TransType; duration: number })} className="text-ink-3 underline hover:text-ink disabled:opacity-30">
          Use on every cut on {c.lane}
        </button>
        <button onClick={() => allCuts(undefined)} className="text-ink-3 underline hover:text-ink">
          Remove all
        </button>
      </div>
    </Section>
  );
}

const ASPECTS: [string, number | null][] = [
  ['Free', null],
  ['16:9', 16 / 9],
  ['9:16', 9 / 16],
  ['1:1', 1],
  ['4:5', 4 / 5],
  ['4:3', 4 / 3],
];
/** Crop: cut the edges off the picture (it then fits the frame; scale it up to fill). */
export function CropSection({ c }: { c: Clip }) {
  const live = useEdl((s) => s.live)!;
  const cropping = useCropUi((s) => s.id) === c.id;
  const cp = cropOf(c);
  const set = (n: { l: number; t: number; r: number; b: number } | undefined, label = 'Crop') => apply(edit(c.id, (x) => ({ ...x, crop: n && (n.l || n.t || n.r || n.b) ? n : undefined })), label);
  const size = () => mediaSize(c.src!);
  const enter = () => {
    const { w, h } = size();
    if (!w || !h) return;
    startCrop(c.id, pictureFit(c, w, h, live.width, live.height).k, cp);
  };
  const aspect = (a: number) => {
    const { w, h } = size();
    if (!w || !h) return;
    // Largest centred box of that shape inside the source
    const src = w / h;
    const fw = a >= src ? 1 : a / src;
    const fh = a >= src ? src / a : 1;
    const r4 = (v: number) => Math.round(v * 10000) / 10000;
    set({ l: r4((1 - fw) / 2), r: r4((1 - fw) / 2), t: r4((1 - fh) / 2), b: r4((1 - fh) / 2) }, 'Crop to aspect');
  };
  const edge = (k: 'l' | 't' | 'r' | 'b', label: string) => (
    <label className="grid grid-cols-[48px_1fr_40px] items-center gap-1.5 text-[12px] text-ink-2">
      {label}
      <input
        type="range"
        min={0}
        max={0.9}
        step={0.005}
        value={cp[k]}
        onChange={(e) => preview(edit(c.id, (x) => ({ ...x, crop: { ...cropOf(x), [k]: Math.min(Number(e.target.value), 0.95 - cp[k === 'l' ? 'r' : k === 'r' ? 'l' : k === 't' ? 'b' : 't']) } })))}
        onPointerUp={(e) => set({ ...cp, [k]: Math.min(Number((e.target as HTMLInputElement).value), 0.95 - cp[k === 'l' ? 'r' : k === 'r' ? 'l' : k === 't' ? 'b' : 't']) })}
        className="w-full accent-[var(--color-gold,#d4a72c)]"
        aria-label={`Crop ${label}`}
      />
      <span className="text-right font-mono text-[11px]">{Math.round(cp[k] * 100)}%</span>
    </label>
  );
  return (
    <Section
      title={`Crop${isCropped(c) ? ' · on' : ''}`}
      right={
        isCropped(c) ? (
          <button onClick={() => (stopCrop(), set(undefined, 'Remove crop'))} className="flex items-center gap-1 text-[11px] text-ink-3 hover:text-ink">
            <RotateCcw size={11} /> Reset
          </button>
        ) : undefined
      }
    >
      <button onClick={cropping ? stopCrop : enter} className={cx('h-7 w-full rounded-[6px] text-[12px] font-semibold', cropping ? 'btn-gold' : 'bg-raised text-ink hover:bg-line')} data-testid="crop-toggle">
        {cropping ? 'Done cropping' : 'Crop on the video…'}
      </button>
      <div className="flex flex-wrap gap-1">
        {ASPECTS.map(([label, a]) => (
          <button key={label} onClick={() => (a ? aspect(a) : enter())} className="h-6 rounded-[6px] bg-raised px-2 font-mono text-[11px] text-ink-2 hover:text-ink" title={a ? `Crop the middle to ${label}` : 'Free crop on the video'}>
            {label}
          </button>
        ))}
      </div>
      {edge('l', 'Left')}
      {edge('r', 'Right')}
      {edge('t', 'Top')}
      {edge('b', 'Bottom')}
      <p className="text-[10px] text-ink-3">A cropped picture fits inside the frame; use Scale to fill it.</p>
    </Section>
  );
}

/**
 * Colour: sliders + looks. Edits every selected picture clip at once (or the adjustment layer's colour).
 * Dragging previews live; letting go is one undo step.
 */
export function ColorSection({ ids }: { ids: string[] }) {
  const live = useEdl((s) => s.live)!;
  const dragging = useRef<{ k: ColorKey; v: number } | null>(null);
  const clips = live.clips.filter((c) => ids.includes(c.id));
  const first = clips[0];
  if (!first) return null;
  const isLayer = first.fx?.type === 'adjust';
  const get = (c: Clip): ColorAdjust => (c.fx?.type === 'adjust' ? c.fx.color : c.color) ?? {};
  const put = (c: Clip, a: ColorAdjust): Clip => {
    const clean = Object.fromEntries(Object.entries(a).filter(([, v]) => v)) as ColorAdjust;
    if (c.fx?.type === 'adjust') return { ...c, fx: { ...c.fx, color: clean } };
    return { ...c, color: Object.keys(clean).length ? clean : undefined };
  };
  const all = (fn: (a: ColorAdjust) => ColorAdjust) => (e: Edl) => ({ ...e, clips: e.clips.map((c) => (ids.includes(c.id) ? put(c, fn(get(c))) : c)) });
  const cur = get(first);
  const row = (k: ColorKey) => {
    const info = COLOR_INFO[k];
    const v = cur[k] ?? 0;
    return (
      <div key={k} className="grid grid-cols-[78px_1fr_44px] items-center gap-1.5 text-[12px]" data-testid={`color-${k}`}>
        <span className={cx('truncate', v ? 'text-gold' : 'text-ink-2')}>{info.label}</span>
        <input
          type="range"
          min={info.min}
          max={info.max}
          step={info.step}
          value={v}
          onChange={(e) => {
            dragging.current = { k, v: Number(e.target.value) };
            preview(all((a) => ({ ...a, [k]: Number(e.target.value) })));
          }}
          onPointerUp={() => dragging.current && apply(all((a) => ({ ...a, [dragging.current!.k]: dragging.current!.v })), info.label)}
          onKeyUp={() => dragging.current && apply(all((a) => ({ ...a, [dragging.current!.k]: dragging.current!.v })), info.label)}
          onDoubleClick={() => apply(all((a) => ({ ...a, [k]: 0 })), `Reset ${info.label}`)}
          className="w-full accent-[var(--color-gold,#d4a72c)]"
          aria-label={info.label}
          title="Double-click to reset"
        />
        <span className="text-right font-mono text-[11px] text-ink-2">
          {Math.round(v * info.scale * 10) / 10}
          {info.unit}
        </span>
      </div>
    );
  };
  return (
    <Section
      title={`${isLayer ? 'Adjustment layer' : 'Colour'}${clips.length > 1 ? ` · ${clips.length} clips` : ''}`}
      right={
        !isNeutral(cur) ? (
          <button onClick={() => apply(all(() => ({})), 'Reset colour')} className="flex items-center gap-1 text-[11px] text-ink-3 hover:text-ink">
            <RotateCcw size={11} /> Reset
          </button>
        ) : undefined
      }
    >
      <div className="flex flex-wrap gap-1">
        {COLOR_PRESETS.map((p) => (
          <button key={p.id} onClick={() => apply(all(() => ({ ...p.adjust })), `Look: ${p.label}`)} className="h-6 rounded-[6px] bg-raised px-2 text-[11px] text-ink-2 hover:text-ink" data-testid={`look-${p.id}`}>
            {p.label}
          </button>
        ))}
      </div>
      {COLOR_KEYS.map(row)}
      {isLayer && <p className="text-[10px] text-ink-3">Colours every picture underneath it for as long as it’s on the timeline. Trim it on X1 to choose when.</p>}
    </Section>
  );
}
