/**
 * CapCut-style clip controls: transform rows with a slider, a value field and a ◆ keyframe toggle,
 * fades, volume, and text styling. Dragging a slider previews live; releasing it is one undo step.
 * When a property is animated, changing it at the playhead adds/updates a keyframe there.
 */
import { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type Hsl, HSL_BANDS, hslNeutral, WHEEL_LABEL, wheelRgb, WHEELS, wheelsNeutral, type HslBand, type HslShift, type Wheel, type WheelId } from '@shared/lut';
import { gradeOf, withGrade, type Grade } from '@shared/grade';
import { api } from '../../lib/api';
import { ChevronLeft, ChevronRight, Diamond, RotateCcw } from 'lucide-react';
import { animated, curvesAt, hslAt, setSnap, snapAnimated, snapAt, snapsOf, toggleSnap, vignetteAnimated, type SnapKind, FONTS, keyframeAt, keyframes, keyTimes, LABELS, propAt, resetProps, setEase, setProp, TEXT_DEFAULT, textStyleOf, toggleKeyframe, WHEEL_KEYS, wheelKeys, wheelsAnimated, wheelsAt, type Ease, type Prop, type TextStyle, type WheelKey } from '@shared/anim';
import { BLEND_MODES, cropOf, isCropped, isPicture, tlAt, LANE_INFO, moveClip, OVERLAY_LANES, type LaneId, KEY_DEFAULT, minSpeed, srcAt, type BlendMode, type ChromaKey, pictureFit, RAMP_PRESETS, rampShape, setRamp, setSpeed, updateClip, type Clip, type Edl, type Ramp } from '@shared/edl';
import { flowState, makeSmooth, removeSmooth, useFlowJobs } from '../../lib/flow';
import { editMatte, startCrop, startMatte, stopCrop, stopMatte, useCropUi, useMatteUi } from '../../lib/fxUi';
import { mediaSize } from './Preview';
import { prevOnLane, TRANSITIONS } from '@shared/transitions';
import { LookPresets, TextPresets, TransitionLibrary, TransThumb } from './Presets';
import { COLOR_INFO, COLOR_KEYS, COLOR_PRESETS, CURVE_CHANNELS, CURVE_PRESETS, curveFn, curvesNeutral, isNeutral, VIGNETTE_DEFAULT, vignetteOn, type ColorAdjust, type ColorKey, type CurveChannel, type Curves, type Vignette } from '@shared/color';
import { apply, preview, setPlayhead, setPlaying, useEdl } from '../../lib/edlStore';
import { shapeAt, shapeBox, shapeKeyAt, toggleShapeKey, trackFromBoxes } from '@shared/matte';
import { Button, cx } from '../../ui';

const UNITS: Record<Prop, { min: number; max: number; step: number; show(v: number): number; read(n: number): number; unit: string }> = {
  x: { min: -1, max: 1, step: 0.001, show: (v) => Math.round(v * 1000) / 10, read: (n) => n / 100, unit: '%' },
  y: { min: -1, max: 1, step: 0.001, show: (v) => Math.round(v * 1000) / 10, read: (n) => n / 100, unit: '%' },
  scale: { min: 0.05, max: 4, step: 0.01, show: (v) => Math.round(v * 100), read: (n) => n / 100, unit: '%' },
  rotation: { min: -180, max: 180, step: 1, show: (v) => Math.round(v * 10) / 10, read: (n) => n, unit: '°' },
  opacity: { min: 0, max: 1, step: 0.01, show: (v) => Math.round(v * 100), read: (n) => n / 100, unit: '%' },
  volume: { min: -40, max: 12, step: 0.5, show: (v) => Math.round(v * 10) / 10, read: (n) => n, unit: 'dB' },
  ...(Object.fromEntries(
    COLOR_KEYS.map((k) => {
      const i = COLOR_INFO[k];
      return [k, { min: i.min, max: i.max, step: i.step, show: (v: number) => Math.round(v * i.scale * 10) / 10, read: (n: number) => n / i.scale, unit: i.unit }];
    }),
  ) as Record<ColorKey, { min: number; max: number; step: number; show(v: number): number; read(n: number): number; unit: string }>),
  vig_amount: { min: -1, max: 1, step: 0.01, show: (v) => Math.round(v * 100), read: (n) => n / 100, unit: '' },
  vig_size: { min: 0.2, max: 1.5, step: 0.01, show: (v) => Math.round(v * 100), read: (n) => n / 100, unit: '' },
  vig_softness: { min: 0, max: 1, step: 0.01, show: (v) => Math.round(v * 100), read: (n) => n / 100, unit: '' },
  ...(Object.fromEntries(WHEEL_KEYS.map((k) => [k, { min: -1, max: 1, step: 0.01, show: (v: number) => Math.round(v * 100), read: (n: number) => n / 100, unit: '' }])) as Record<
    WheelKey,
    { min: number; max: number; step: number; show(v: number): number; read(n: number): number; unit: string }
  >),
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
      {isPicture(c.lane) && c.src && (
        <label className="flex items-center justify-between gap-2 text-[12px] text-ink-2" title={BLEND_MODES.find((b) => b.id === (c.blend ?? 'normal'))?.hint}>
          Blend
          <select
            value={c.blend ?? 'normal'}
            onChange={(e) => apply(edit(c.id, (x) => ({ ...x, blend: e.target.value === 'normal' ? undefined : (e.target.value as BlendMode) })), 'Blend mode')}
            className="field h-7 w-32 px-2 text-[12px]"
            aria-label="Blend mode"
          >
            {BLEND_MODES.map((b) => (
              <option key={b.id} value={b.id}>
                {b.label}
              </option>
            ))}
          </select>
        </label>
      )}
      {c.blend && c.blend !== 'normal' && <p className="text-[10px] text-ink-3">{BLEND_MODES.find((b) => b.id === c.blend)?.hint}.</p>}
      {isPicture(c.lane) && c.lane !== 'V1' && c.src && (
        <label className="flex items-center justify-between gap-2 text-[12px] text-ink-2" title="Which track the clip is on (higher tracks are drawn on top)">
          Track
          <select value={c.lane} onChange={(e) => apply((x) => moveClip(x, c.id, c.start, e.target.value as LaneId), 'Move to track')} className="field h-7 w-32 px-2 text-[12px]" aria-label="Track">
            {(['V2', ...OVERLAY_LANES] as LaneId[]).map((l) => (
              <option key={l} value={l}>
                {LANE_INFO[l].name}
              </option>
            ))}
          </select>
        </label>
      )}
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
      <TextPresets c={c} />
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
// curve editor: speed on a log scale from 0.1× to 10×
const LOG_LO = Math.log(0.1);
const LOG_HI = Math.log(10);
const yOf = (v: number, h: number) => h - ((Math.log(Math.max(0.1, Math.min(10, v))) - LOG_LO) / (LOG_HI - LOG_LO)) * h;
const vOf = (y: number, h: number) => Math.round(Math.exp(LOG_LO + (1 - y / h) * (LOG_HI - LOG_LO)) * 100) / 100;

/** A speed curve as a little graph (presets) or an editor (drag points; double-click to add or remove one). */
function RampGraph({ shape, w, h, edit, onChange, onCommit }: { shape: Ramp; w: number; h: number; edit?: boolean; onChange?(s: Ramp): void; onCommit?(s: Ramp): void }) {
  const ref = useRef<SVGSVGElement>(null);
  const drag = useRef<{ i: number; cur: Ramp } | null>(null);
  const pts = [...shape].sort((a, b) => a[0] - b[0]);
  const path = pts.map(([p, v], i) => `${i ? 'L' : 'M'}${(p * w).toFixed(1)},${yOf(v, h).toFixed(1)}`).join(' ');
  const local = (ev: React.PointerEvent | React.MouseEvent) => {
    const r = ref.current!.getBoundingClientRect();
    return { p: Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width)), y: Math.max(0, Math.min(h, ((ev.clientY - r.top) / r.height) * h)) };
  };
  return (
    <svg
      ref={ref}
      viewBox={`0 0 ${w} ${h}`}
      className={cx('block w-full rounded-[5px] bg-black/40', edit && 'cursor-crosshair touch-none')}
      style={{ height: edit ? h : undefined }}
      onPointerMove={(ev) => {
        if (!drag.current || !edit) return;
        const { p, y } = local(ev);
        const next = drag.current.cur.map((q, j) => (j === drag.current!.i ? ([j === 0 ? 0 : j === drag.current!.cur.length - 1 ? 1 : p, vOf(y, h)] as [number, number]) : q));
        drag.current.cur = next;
        onChange?.(next);
      }}
      onPointerUp={() => {
        if (drag.current) onCommit?.(drag.current.cur);
        drag.current = null;
      }}
      onDoubleClick={(ev) => {
        if (!edit) return;
        const { p, y } = local(ev);
        const near = pts.findIndex(([q, v]) => Math.abs(q * w - p * w) < 8 && Math.abs(yOf(v, h) - y) < 8);
        if (near > 0 && near < pts.length - 1) onCommit?.(pts.filter((_, j) => j !== near));
        else if (near < 0) onCommit?.([...pts, [p, vOf(y, h)] as [number, number]].sort((a, b) => a[0] - b[0]));
      }}
    >
      <line x1={0} x2={w} y1={yOf(1, h)} y2={yOf(1, h)} stroke="rgba(255,255,255,0.25)" strokeDasharray="3 3" />
      {edit && (
        <>
          <text x={3} y={yOf(1, h) - 3} fontSize={9} fill="rgba(255,255,255,0.45)">1×</text>
          <text x={3} y={10} fontSize={9} fill="rgba(255,255,255,0.45)">10×</text>
          <text x={3} y={h - 3} fontSize={9} fill="rgba(255,255,255,0.45)">0.1×</text>
        </>
      )}
      <path d={path} fill="none" stroke="var(--color-gold,#d4a72c)" strokeWidth={edit ? 2 : 1.6} />
      {edit &&
        pts.map(([p, v], i) => (
          <circle
            key={i}
            cx={p * w}
            cy={yOf(v, h)}
            r={5}
            className="cursor-grab fill-[var(--color-gold,#d4a72c)] stroke-black"
            onPointerDown={(ev) => {
              (ev.target as Element).setPointerCapture(ev.pointerId);
              drag.current = { i, cur: pts };
            }}
          >
            <title>{`${v}× — drag; double-click to remove`}</title>
          </circle>
        ))}
    </svg>
  );
}

/** Speed: steady (0.25×…5×) or a curve (ramps, CapCut-style); smooth slow-mo renders optical-flow frames. */
export function SpeedSection({ c }: { c: Clip }) {
  const shape = rampShape(c);
  const [mode, setMode] = useState<'normal' | 'curve'>(shape ? 'curve' : 'normal');
  const [msg, setMsg] = useState<string | null>(null);
  const job = useFlowJobs((s) => s[c.id]);
  const v = c.speed ?? 1;
  const set = (n: number) => apply((e) => setSpeed(e, c.id, n), `Speed ${n}×`);
  const setCurve = (sh: Ramp | null, label: string) => apply((e) => setRamp(e, c.id, sh), label);
  const preset = shape ? RAMP_PRESETS.find((p) => JSON.stringify(p.shape) === JSON.stringify(shape.map(([p, v]) => [Math.round(p * 100) / 100, v]))) : null;
  const slow = minSpeed(c) < 0.999;
  const fs = flowState(c);
  return (
    <Section title={`Speed · ${shape ? (preset ? preset.label : 'curve') : `${v}×`}`} right={<span className="font-mono text-[10px] text-ink-3">{c.duration.toFixed(2)} s</span>}>
      <div className="flex gap-1">
        {(['normal', 'curve'] as const).map((m) => (
          <button key={m} onClick={() => setMode(m)} className={cx('h-6 flex-1 rounded-[6px] text-[11px]', mode === m ? 'bg-raised font-semibold text-gold' : 'text-ink-3 hover:text-ink')}>
            {m === 'normal' ? 'Normal' : 'Curve (ramp)'}
          </button>
        ))}
      </div>
      {mode === 'normal' ? (
        <div className="flex flex-wrap gap-1">
          {SPEEDS.map((n) => (
            <button key={n} onClick={() => set(n)} className={cx('h-6 rounded-[6px] px-2 font-mono text-[11px]', !shape && n === v ? 'bg-gold font-semibold text-black' : 'bg-raised text-ink-2 hover:text-ink')}>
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
              if (Number.isFinite(n) && n > 0 && n !== v) set(Math.max(0.1, Math.min(16, n)));
            }}
            className="field h-6 w-16 px-1 text-right font-mono text-[11px]"
            aria-label="Custom speed"
            title="Custom speed (0.1–16×)"
          />
        </div>
      ) : (
        <div className="space-y-1.5" data-testid="speed-curve">
          <div className="grid grid-cols-4 gap-1">
            {RAMP_PRESETS.map((p) => (
              <button
                key={p.id}
                onClick={() => setCurve(p.shape, `Speed curve: ${p.label}`)}
                className={cx('overflow-hidden rounded-[6px] border p-0.5 text-[9px]', preset?.id === p.id ? 'border-gold text-gold' : 'border-line text-ink-2 hover:text-ink')}
                title={p.label}
                data-testid={`ramp-${p.id}`}
              >
                <RampGraph shape={p.shape} w={60} h={26} />
                <span className="block truncate">{p.label}</span>
              </button>
            ))}
          </div>
          <RampGraph
            shape={shape ?? [[0, 1], [1, 1]]}
            w={260}
            h={90}
            edit
            onChange={(sh) => preview((e) => setRamp(e, c.id, sh))}
            onCommit={(sh) => setCurve(sh, 'Edit speed curve')}
          />
          <div className="flex justify-between text-[10px] text-ink-3">
            <span>Drag the points · double-click to add or remove one</span>
            {shape && (
              <button onClick={() => setCurve(null, 'Remove speed curve')} className="underline hover:text-ink">
                Steady speed
              </button>
            )}
          </div>
        </div>
      )}
      {slow && (
        <div className="rounded-[6px] bg-raised/60 px-2 py-1.5 text-[11px]" data-testid="smooth-slowmo">
          <div className="flex items-center gap-2">
            <span className="flex-1 font-semibold text-ink-2">
              Smooth slow-mo {fs === 'ok' ? <span className="text-payoff">· on ({c.flow!.fps} fps)</span> : fs === 'stale' ? <span className="text-gold">· needs updating</span> : <span className="font-normal text-ink-3">(optical flow)</span>}
            </span>
            {job ? (
              <span className="font-mono text-gold">{Math.round(job.progress * 100)}%</span>
            ) : fs === 'ok' ? (
              <button onClick={() => removeSmooth(c.id)} className="text-ink-3 underline hover:text-ink">
                Off
              </button>
            ) : (
              <button
                onClick={async () => {
                  setMsg(null);
                  try {
                    setMsg(await makeSmooth(c.id));
                  } catch (x) {
                    setMsg((x as Error).message);
                  }
                }}
                className="rounded-[5px] bg-gold px-2 py-0.5 font-semibold text-black"
                data-testid="make-smooth"
              >
                {fs === 'stale' ? 'Update' : 'Make smooth'}
              </button>
            )}
          </div>
          {job && (
            <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-black/40">
              <div className="h-full bg-gold transition-[width]" style={{ width: `${Math.max(3, job.progress * 100)}%` }} />
            </div>
          )}
          <p className="mt-0.5 text-[10px] leading-snug text-ink-3">
            {job?.step ?? msg ?? 'Without it, slow parts repeat frames (choppy on 30/60 fps footage). With it, the in-between frames are invented from the motion (like Twixtor). Rendered once, used by the preview and the export.'}
          </p>
        </div>
      )}
      <p className="text-[10px] text-ink-3">Sound keeps its pitch and follows the curve. Clips after it on the same track move to close or open the gap.</p>
    </Section>
  );
}

/** Transition into this clip from the one before it on the same track (centred on the cut). */
export function TransitionSection({ c }: { c: Clip }) {
  const live = useEdl((s) => s.live)!;
  const prev = prevOnLane(live, c);
  const cur = c.transIn;
  type TransIn = NonNullable<Clip['transIn']>;
  const set = (t: TransIn | undefined, label: string) => apply(edit(c.id, (x) => ({ ...x, transIn: t })), label);
  const dur = cur?.duration ?? 0.5;
  const allCuts = (t: TransIn | undefined) =>
    apply((e) => ({ ...e, clips: e.clips.map((x) => (x.lane === c.lane && prevOnLane(e, x) ? { ...x, transIn: t } : x)) }), t ? 'Transition on every cut' : 'Remove all transitions');
  const label = cur ? (cur.type === 'custom' ? cur.def?.name ?? 'Custom' : TRANSITIONS.find((x) => x.id === cur.type)?.label ?? cur.type) : '';
  return (
    <Section title={`Transition in${cur ? ` · ${label}` : ''}`}>
      {!prev && <p className="text-[11px] text-ink-3">No clip right before this one on {c.lane}: only the dips and hard-cut styles show here (e.g. fade in from black, camera flash).</p>}
      <div className="grid grid-cols-4 gap-1">
        <button onClick={() => set(undefined, 'Remove transition')} className={cx('flex h-[52px] items-center justify-center rounded-[6px] text-[11px]', !cur ? 'bg-gold font-semibold text-black' : 'bg-raised text-ink-2 hover:text-ink')}>
          None
        </button>
        {TRANSITIONS.map((t) => (
          <button
            key={t.id}
            onClick={() => set({ type: t.id, duration: dur }, `Transition: ${t.label}`)}
            className={cx('overflow-hidden rounded-[6px] border text-[10px]', cur?.type === t.id ? 'border-gold font-semibold text-gold' : 'border-line text-ink-2 hover:text-ink')}
            title={`${t.label} (hover to play)`}
          >
            <TransThumb type={t.id} w={56} h={32} play={cur?.type === t.id} />
            <span className="block truncate px-0.5 py-px">{t.label}</span>
          </button>
        ))}
      </div>
      <TransitionLibrary c={c} dur={dur} set={set} />
      {cur && (
        <label className="flex items-center gap-2 text-[12px] text-ink-2">
          Length
          <input
            type="range"
            min={0.2}
            max={2}
            step={0.05}
            value={dur}
            onChange={(e) => preview(edit(c.id, (x) => ({ ...x, transIn: { ...cur, duration: Number(e.target.value) } })))}
            onPointerUp={(e) => set({ ...cur, duration: Number((e.target as HTMLInputElement).value) }, 'Transition length')}
            className="flex-1 accent-[var(--color-gold,#d4a72c)]"
            aria-label="Transition length"
          />
          <span className="w-10 text-right font-mono text-gold">{dur.toFixed(2)} s</span>
        </label>
      )}
      <div className="flex gap-2 text-[11px]">
        <button disabled={!cur} onClick={() => allCuts(cur)} className="text-ink-3 underline hover:text-ink disabled:opacity-30">
          Use on every cut on {c.lane}
        </button>
        <button onClick={() => allCuts(undefined)} className="text-ink-3 underline hover:text-ink">
          Remove all
        </button>
      </div>
    </Section>
  );
}

const MATTE_MODES = [
  { id: 'keep', label: 'Keep inside', hint: 'Only what’s inside survives (cut off lights, stands, the edges of the screen)', color: '#3fd07a' },
  { id: 'remove', label: 'Remove inside', hint: 'What’s inside disappears', color: '#ff5a5a' },
  { id: 'protect', label: 'Protect', hint: 'The green screen can’t remove anything inside (green clothes, props)', color: '#5ab0ff' },
] as const;
/** Garbage matte: shapes that keep, remove or protect parts of the picture. */
export function MatteSection({ c }: { c: Clip }) {
  const ui = useMatteUi();
  const [mode, setMode] = useState<'keep' | 'remove' | 'protect'>('keep');
  const m = c.matte;
  const drawingHere = ui.clipId === c.id;
  const setShapes = (fn: (sh: NonNullable<Clip['matte']>['shapes']) => NonNullable<Clip['matte']>['shapes'], label: string) =>
    apply(
      edit(c.id, (x) => {
        const shapes = fn(x.matte?.shapes ?? []);
        return { ...x, matte: shapes.length ? { feather: x.matte?.feather ?? 0.01, shapes } : undefined };
      }),
      label,
    );
  const draw = (kind: 'rect' | 'ellipse' | 'poly') => {
    setPlaying(false);
    startMatte(c.id, kind, mode);
  };
  // Follow what's inside shape i through the clip, from where it is at the playhead (vision pack tracker)
  const [tracking, setTracking] = useState<{ i: number; step: string; p: number } | null>(null);
  const [trackErr, setTrackErr] = useState<string | null>(null);
  const [followSize, setFollowSize] = useState(false);
  const playhead = useEdl((s) => s.playhead);
  const rel = Math.max(0, Math.min(c.duration, playhead - c.start));
  const editing = ui.editing === c.id;
  // roto = cut the object out on every frame and keyframe the shape to its outline
  const track = async (i: number, roto = false) => {
    const cur = useEdl.getState().live?.clips.find((x) => x.id === c.id);
    if (!cur?.matte || !cur.src) return;
    setPlaying(false);
    setTrackErr(null);
    const ph = useEdl.getState().playhead;
    const t = Math.max(cur.start, Math.min(cur.start + cur.duration - 0.01, ph));
    const sh = shapeAt(cur.matte.shapes[i], t - cur.start);
    const b = shapeBox(sh);
    // roto: a little room around the shape (the cut-out can't reach outside the box)
    const pad = roto ? 0.08 : 0;
    const bw = b.x1 - b.x0;
    const bh = b.y1 - b.y0;
    const x0 = Math.max(0, b.x0 - bw * pad);
    const y0 = Math.max(0, b.y0 - bh * pad);
    const box = { x: x0, y: y0, w: Math.max(0.005, Math.min(1, b.x1 + bw * pad) - x0), h: Math.max(0.005, Math.min(1, b.y1 + bh * pad) - y0) };
    setTracking({ i, step: roto ? 'Starting the cut-out' : 'Starting the tracker', p: 0 });
    try {
      let j = (await api.trackMatte({ src: cur.src, from: srcAt(cur, cur.start), to: srcAt(cur, cur.start + cur.duration), at: srcAt(cur, t), box, roto })).job;
      while (j.status === 'running') {
        await new Promise((r) => setTimeout(r, 700));
        j = await api.job(j.id);
        setTracking({ i, step: j.step ?? 'Tracking', p: j.progress ?? 0 });
      }
      if (j.status !== 'done') throw new Error(j.error ?? 'Tracking failed');
      const samples = (j.result as { samples: { t: number; x: number; y: number; w: number; h: number; pts?: [number, number][] }[] }).samples;
      if (samples.length < 2) throw new Error('The tracker lost it straight away: try a bigger shape around something with clear detail.');
      if (roto) {
        const keys = samples
          .filter((p) => p.pts)
          .map((p) => ({ t: +(tlAt(cur, p.t) - cur.start).toFixed(3), pts: p.pts! }))
          .filter((k, n, a) => k.t >= -0.05 && k.t <= cur.duration + 0.05 && (n === 0 || k.t - a[n - 1].t > 1e-3));
        if (keys.length < 2) throw new Error("Couldn't cut it out: draw the shape around the whole thing, with a little room.");
        setShapes((list) => list.map((x, j2) => (j2 === i ? { kind: 'poly', mode: x.mode, pts: keys[0].pts, keys } : x)), 'Rotoscope matte shape');
        return;
      }
      const tr = trackFromBoxes(sh, samples, (sT) => tlAt(cur, sT) - cur.start, box, { scale: followSize });
      setShapes((list) => list.map((x, j2) => (j2 === i ? { ...sh, track: tr } : x)), 'Track matte shape');
    } catch (x) {
      setTrackErr((x as Error).message);
    } finally {
      setTracking(null);
    }
  };
  return (
    <Section title={`Matte${m?.shapes.length ? ` · ${m.shapes.length} shape${m.shapes.length === 1 ? '' : 's'}` : ''}`} right={drawingHere ? <button onClick={stopMatte} className="text-[11px] text-gold">Cancel</button> : undefined}>
      <div className="flex gap-1">
        {MATTE_MODES.map((md) => (
          <button key={md.id} onClick={() => setMode(md.id)} title={md.hint} className={cx('h-6 flex-1 rounded-[6px] text-[11px]', mode === md.id ? 'font-semibold text-black' : 'bg-raised text-ink-2 hover:text-ink')} style={mode === md.id ? { background: md.color } : undefined}>
            {md.label}
          </button>
        ))}
      </div>
      <div className="flex gap-1">
        {(
          [
            ['rect', 'Rectangle'],
            ['ellipse', 'Ellipse'],
            ['poly', 'Polygon'],
          ] as const
        ).map(([k, l]) => (
          <button key={k} onClick={() => draw(k)} className={cx('h-7 flex-1 rounded-[6px] text-[11px]', drawingHere && ui.kind === k ? 'bg-gold font-semibold text-black' : 'bg-raised text-ink-2 hover:text-ink')} data-testid={`matte-${k}`}>
            Draw {l.toLowerCase()}
          </button>
        ))}
      </div>
      {m?.shapes.map((sh, i) => (
        <div key={i} className="flex items-center gap-1.5 text-[11px] text-ink-2">
          <span className="h-2.5 w-2.5 rounded-full" style={{ background: MATTE_MODES.find((x) => x.id === sh.mode)!.color }} />
          <span className="w-16">{sh.kind === 'rect' ? 'Rectangle' : sh.kind === 'ellipse' ? 'Ellipse' : `Polygon (${sh.pts.length})`}</span>
          <select value={sh.mode} onChange={(e) => setShapes((list) => list.map((x, j) => (j === i ? { ...x, mode: e.target.value as typeof sh.mode } : x)), 'Matte mode')} className="field h-6 flex-1 px-1 text-[11px]" aria-label="Shape mode">
            {MATTE_MODES.map((md) => (
              <option key={md.id} value={md.id}>
                {md.label}
              </option>
            ))}
          </select>
          <button
            onClick={() => setShapes((list) => list.map((x, j) => (j === i ? toggleShapeKey(x, rel) : x)), shapeKeyAt(sh, rel) ? 'Remove matte keyframe' : 'Matte keyframe')}
            className={cx('w-4 text-[12px] leading-none', shapeKeyAt(sh, rel) ? 'text-gold' : sh.keys?.length ? 'text-ink-2 hover:text-gold' : 'text-ink-3 hover:text-gold')}
            title={shapeKeyAt(sh, rel) ? 'Remove the keyframe here' : sh.keys?.length ? 'Add a keyframe here (or just drag its points: Edit points)' : 'Animate this shape: keyframe it here, then move the playhead and change it'}
            data-testid={`matte-key-${i}`}
          >
            {shapeKeyAt(sh, rel) ? '◆' : '◇'}
          </button>
          {sh.track ? (
            <button onClick={() => setShapes((list) => list.map((x, j) => (j === i ? { ...x, track: undefined } : x)), 'Stop tracking')} className="rounded-[5px] bg-payoff/20 px-1.5 text-[10px] font-semibold text-payoff" title="It follows something; click to stop">
              Tracked ✓
            </button>
          ) : (
            <>
              <button onClick={() => track(i)} disabled={!!tracking} className="rounded-[5px] bg-raised px-1.5 text-[10px] text-ink-2 hover:text-gold disabled:opacity-40" title="Follow what's inside it through the clip (from the playhead, forwards and backwards)" data-testid={`matte-track-${i}`}>
                Track
              </button>
              <button onClick={() => track(i, true)} disabled={!!tracking} className="rounded-[5px] bg-raised px-1.5 text-[10px] text-ink-2 hover:text-gold disabled:opacity-40" title="Rotoscope: cut out what's inside it on every frame (from the playhead, forwards and backwards) and keyframe the shape to its outline" data-testid={`matte-roto-${i}`}>
                Roto
              </button>
            </>
          )}
          <button onClick={() => setShapes((list) => list.filter((_, j) => j !== i), 'Remove matte shape')} className="text-ink-3 hover:text-rec" title="Delete this shape">
            ✕
          </button>
        </div>
      ))}
      {!!m?.shapes.length && (
        <div className="flex items-center gap-1">
          <button onClick={() => editMatte(editing ? null : c.id)} className={cx('h-6 flex-1 rounded-[6px] text-[11px]', editing ? 'bg-gold font-semibold text-black' : 'bg-raised text-ink-2 hover:text-ink')} title="Drag the shapes' points on the video. On an animated shape that sets a keyframe at the playhead." data-testid="matte-edit">
            {editing ? 'Done editing points' : 'Edit points'}
          </button>
          {(() => {
            const ks = [...new Set(m.shapes.flatMap((x) => (x.keys ?? []).map((k) => k.t)))].sort((a, b) => a - b);
            if (!ks.length) return null;
            const prev = [...ks].reverse().find((k) => k < rel - 1 / 60);
            const next = ks.find((k) => k > rel + 1 / 60);
            const go = (k: number | undefined) => k != null && (setPlaying(false), setPlayhead(c.start + k + 1e-4));
            return (
              <>
                <button onClick={() => go(prev)} disabled={prev == null} className="h-6 rounded-[6px] bg-raised px-1.5 text-[11px] text-ink-2 hover:text-ink disabled:opacity-30" title="Previous matte keyframe">
                  ◀◆
                </button>
                <span className="text-[10px] text-ink-3">{ks.length} keys</span>
                <button onClick={() => go(next)} disabled={next == null} className="h-6 rounded-[6px] bg-raised px-1.5 text-[11px] text-ink-2 hover:text-ink disabled:opacity-30" title="Next matte keyframe">
                  ◆▶
                </button>
              </>
            );
          })()}
        </div>
      )}
      {!!m?.shapes.length && (
        <label className="flex items-center gap-1.5 text-[10px] text-ink-3" title="Also grow and shrink the shape with the tracked object (for things moving towards or away from the camera)">
          <input type="checkbox" checked={followSize} onChange={(e) => setFollowSize(e.target.checked)} />
          Tracking also follows size
        </label>
      )}
      {tracking && (
        <div className="space-y-0.5">
          <div className="text-[10px] text-gold">{tracking.step}…</div>
          <div className="h-1.5 overflow-hidden rounded-full bg-black/40">
            <div className="h-full bg-gold transition-[width]" style={{ width: `${Math.max(3, tracking.p * 100)}%` }} />
          </div>
        </div>
      )}
      {trackErr && <p className="text-[10px] text-rec">{trackErr}</p>}
      {m && (
        <label className="grid grid-cols-[70px_1fr_36px] items-center gap-1.5 text-[12px] text-ink-2" title="Soft edges">
          Feather
          <input
            type="range"
            min={0}
            max={0.08}
            step={0.002}
            defaultValue={m.feather}
            key={`${c.id}-feather-${m.feather}`}
            onPointerUp={(e) => apply(edit(c.id, (x) => ({ ...x, matte: { ...x.matte!, feather: Number((e.target as HTMLInputElement).value) } })), 'Matte feather')}
            className="w-full accent-[var(--color-gold,#d4a72c)]"
            aria-label="Matte feather"
          />
          <span className="text-right font-mono text-[11px]">{Math.round(m.feather * 1000) / 10}%</span>
        </label>
      )}
      <p className="text-[10px] leading-snug text-ink-3">Draw on the video. Shapes stick to the footage when you move, scale or crop the clip. With a green screen: Keep cuts off the rig around it, Protect saves green clothes.</p>
    </Section>
  );
}

/** Green / blue screen removal (chroma key). */
export function KeySection({ c }: { c: Clip }) {
  const k = c.key;
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const set = (p: Partial<ChromaKey> | null, label = 'Green screen') => apply(edit(c.id, (x) => ({ ...x, key: p === null ? undefined : { ...(x.key ?? KEY_DEFAULT), ...p } })), label);
  const detect = async () => {
    if (!c.src) return;
    setBusy(true);
    setMsg(null);
    try {
      const t = useEdl.getState().playhead;
      const rel = t >= c.start && t < c.start + c.duration ? t : c.start + c.duration / 2;
      const { color } = await api.keyColor(c.src, srcAt(c, rel));
      if (color) set({ color }, 'Green screen: detect colour');
      else setMsg('No green or blue screen found at the edges of this frame: pick the colour yourself.');
    } finally {
      setBusy(false);
    }
  };
  const slider = (label: string, key: 'similarity' | 'smooth' | 'spill', min: number, max: number, hint: string) => (
    <label className="grid grid-cols-[70px_1fr_36px] items-center gap-1.5 text-[12px] text-ink-2" title={hint}>
      {label}
      <input
        type="range"
        min={min}
        max={max}
        step={0.01}
        defaultValue={k![key]}
        key={`${c.id}-${key}-${k![key]}`}
        onChange={(e) => preview(edit(c.id, (x) => ({ ...x, key: { ...x.key!, [key]: Number(e.target.value) } })))}
        onPointerUp={(e) => set({ [key]: Number((e.target as HTMLInputElement).value) })}
        className="w-full accent-[var(--color-gold,#d4a72c)]"
        aria-label={label}
      />
      <span className="text-right font-mono text-[11px]">{Math.round(k![key] * 100)}</span>
    </label>
  );
  return (
    <Section
      title={`Green screen${k ? ' · on' : ''}`}
      right={
        k ? (
          <button onClick={() => set(null, 'Green screen off')} className="text-[11px] text-ink-3 hover:text-ink">
            Off
          </button>
        ) : undefined
      }
    >
      {!k ? (
        <div className="flex gap-1">
          <button onClick={() => set({ color: '#00ff00' }, 'Green screen')} className="h-7 flex-1 rounded-[6px] bg-raised text-[11px] text-ink-2 hover:text-ink" data-testid="key-green">
            Remove green
          </button>
          <button onClick={() => set({ color: '#0047bb' }, 'Blue screen')} className="h-7 flex-1 rounded-[6px] bg-raised text-[11px] text-ink-2 hover:text-ink">
            Remove blue
          </button>
          <button onClick={detect} disabled={busy} className="h-7 flex-1 rounded-[6px] bg-gold text-[11px] font-semibold text-black disabled:opacity-50" data-testid="key-auto">
            {busy ? 'Looking…' : 'Auto'}
          </button>
        </div>
      ) : (
        <>
          <div className="flex items-center gap-2 text-[12px] text-ink-2">
            Colour
            <input type="color" value={k.color} onChange={(e) => set({ color: e.target.value })} className="h-7 w-10 bg-transparent" aria-label="Key colour" />
            <span className="font-mono text-[11px] text-ink-3">{k.color}</span>
            <button onClick={detect} disabled={busy} className="ml-auto text-[11px] text-ink-3 underline hover:text-ink" title="Find the screen colour in this frame">
              {busy ? 'Looking…' : 'Detect'}
            </button>
          </div>
          {slider('Similarity', 'similarity', 0.01, 0.8, 'How close to the key colour a pixel has to be to disappear. Raise it until the screen is gone, lower it if the subject gets holes.')}
          {slider('Smoothness', 'smooth', 0, 0.5, 'Soft edges: how gradually pixels fade out near the threshold')}
          {slider('Spill', 'spill', 0, 1, 'Removes the green (or blue) glow the screen casts on hair and edges')}
        </>
      )}
      {msg && <p className="text-[10px] text-gold">{msg}</p>}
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
      <LookPresets ids={ids} />
      {clips.length === 1 ? COLOR_KEYS.map((k) => <PropRow key={k} c={first} p={k} />) : COLOR_KEYS.map(row)}
      {clips.length === 1 && <p className="text-[10px] text-ink-3">◆ keyframes colour too: e.g. fade to black & white, or warm up over a shot.</p>}
      {isLayer && <p className="text-[10px] text-ink-3">Colours every picture underneath it for as long as it’s on the timeline. Trim it on X1 to choose when.</p>}
    </Section>
  );
}

// ── Curves ───────────────────────────────────────────────────────────────────
const CH_COLOR: Record<CurveChannel, string> = { master: '#e8e8e8', r: '#ff5a5a', g: '#4cd964', b: '#4f8fff' };
const curvesOf = (c: Clip): Curves | undefined => (c.fx?.type === 'adjust' ? c.fx.curves : c.curves);
const withCurves = (c: Clip, cv: Curves | undefined): Clip => {
  const clean = cv && !curvesNeutral(cv) ? cv : undefined;
  return c.fx?.type === 'adjust' ? { ...c, fx: { ...c.fx, curves: clean } } : { ...c, curves: clean };
};

/** Curves editor: drag points, click to add, double-click a point to remove it. Applies to every id. */
export function CurvesSection({ ids }: { ids: string[] }) {
  const live = useEdl((s) => s.live)!;
  const [ch, setCh] = useState<CurveChannel>('master');
  const box = useRef<SVGSVGElement>(null);
  const playhead = useEdl((s) => s.playhead);
  const first = live.clips.find((c) => ids.includes(c.id));
  if (!first) return null;
  const cv = curvesAt(first, Math.max(0, Math.min(first.duration, playhead - first.start))) ?? {};
  const pts: [number, number][] = cv[ch]?.length ? cv[ch]! : [[0, 0], [1, 1]];
  const all = (fn: (cv: Curves) => Curves) => snapEdit(ids, 'curves', playhead, fn);
  const setPts = (p: [number, number][]) => (x: Curves) => ({ ...x, [ch]: p.map(([a, b]) => [Math.round(a * 1000) / 1000, Math.round(b * 1000) / 1000] as [number, number]) });
  const S = 168;
  const toXY = (ev: { clientX: number; clientY: number }) => {
    const r = box.current!.getBoundingClientRect();
    return [Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width)), Math.max(0, Math.min(1, 1 - (ev.clientY - r.top) / r.height))] as [number, number];
  };
  const drag = (i: number) => (ev: React.PointerEvent) => {
    ev.stopPropagation();
    ev.preventDefault();
    let fn: ((e: Edl) => Edl) | null = null;
    const move = (m: PointerEvent) => {
      const [x, y] = toXY(m);
      const lo = i === 0 ? 0 : pts[i - 1][0] + 0.01;
      const hi = i === pts.length - 1 ? 1 : pts[i + 1][0] - 0.01;
      const np = pts.map((p, j) => (j === i ? ([i === 0 ? Math.min(x, hi) : i === pts.length - 1 ? Math.max(x, lo) : Math.max(lo, Math.min(hi, x)), y] as [number, number]) : p));
      fn = all(setPts(np));
      preview(fn);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      if (fn) apply(fn, 'Curves');
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  const add = (ev: React.PointerEvent) => {
    const [x, y] = toXY(ev);
    if (pts.some((p) => Math.abs(p[0] - x) < 0.03)) return;
    apply(all(setPts([...pts, [x, y]].sort((a, b) => a[0] - b[0]) as [number, number][])), 'Curves: add point');
  };
  const f = curveFn(pts);
  const path = Array.from({ length: 65 }, (_, i) => {
    const x = i / 64;
    return `${i ? 'L' : 'M'}${(x * S).toFixed(1)},${((1 - f(x)) * S).toFixed(1)}`;
  }).join(' ');
  return (
    <Section
      title={`Curves${curvesNeutral(cv) && !snapAnimated(first, 'curves') ? '' : ' · on'}${snapAnimated(first, 'curves') ? ' · animated' : ''}`}
      right={
        <span className="flex items-center gap-1">
          {ids.length === 1 && <SnapKeys c={first} kind="curves" />}
          {!curvesNeutral(cv) || snapAnimated(first, 'curves') ? (
            <button
              onClick={() => apply((e) => ({ ...e, clips: e.clips.map((c) => (ids.includes(c.id) ? withCurves({ ...c, snaps: { ...(c.snaps ?? {}), curves: undefined } }, undefined) : c)) }), 'Reset curves')}
              className="flex items-center gap-1 text-[11px] text-ink-3 hover:text-ink"
            >
              <RotateCcw size={11} /> Reset
            </button>
          ) : null}
        </span>
      }
    >
      <div className="flex gap-1">
        {CURVE_CHANNELS.map((k) => (
          <button key={k} onClick={() => setCh(k)} className={cx('h-6 flex-1 rounded-[6px] text-[11px] font-semibold', ch === k ? 'bg-raised ring-1 ring-gold/60' : 'text-ink-3 hover:text-ink')} style={{ color: ch === k ? CH_COLOR[k] : undefined }}>
            {k === 'master' ? 'RGB' : k.toUpperCase()}
          </button>
        ))}
      </div>
      <svg ref={box} viewBox={`0 0 ${S} ${S}`} className="aspect-square w-full cursor-crosshair touch-none rounded-[6px] bg-black/40" onPointerDown={add} data-testid="curves-box">
        {[0.25, 0.5, 0.75].map((g) => (
          <g key={g} stroke="rgba(255,255,255,0.08)">
            <line x1={g * S} y1={0} x2={g * S} y2={S} />
            <line x1={0} y1={g * S} x2={S} y2={g * S} />
          </g>
        ))}
        <line x1={0} y1={S} x2={S} y2={0} stroke="rgba(255,255,255,0.15)" strokeDasharray="3 3" />
        <path d={path} fill="none" stroke={CH_COLOR[ch]} strokeWidth={2} />
        {pts.map(([x, y], i) => (
          <circle
            key={i}
            cx={x * S}
            cy={(1 - y) * S}
            r={5}
            fill="#111"
            stroke={CH_COLOR[ch]}
            strokeWidth={2}
            className="cursor-grab"
            onPointerDown={drag(i)}
            onDoubleClick={(ev) => {
              ev.stopPropagation();
              if (i > 0 && i < pts.length - 1) apply(all(setPts(pts.filter((_, j) => j !== i))), 'Curves: remove point');
            }}
          />
        ))}
      </svg>
      <div className="flex flex-wrap gap-1">
        {CURVE_PRESETS.map((p) => (
          <button key={p.id} onClick={() => apply(all(() => ({ ...p.curves })), `Curves: ${p.label}`)} className="h-6 rounded-[6px] bg-raised px-2 text-[11px] text-ink-2 hover:text-ink">
            {p.label}
          </button>
        ))}
      </div>
      <p className="text-[10px] text-ink-3">Click to add a point, drag to bend, double-click a point to remove it.</p>
    </Section>
  );
}

// ── Vignette ─────────────────────────────────────────────────────────────────
const vigOf = (c: Clip): Vignette | undefined => (c.fx?.type === 'adjust' ? c.fx.vignette : c.vignette);
const withVig = (c: Clip, v: Vignette | undefined): Clip => (c.fx?.type === 'adjust' ? { ...c, fx: { ...c.fx, vignette: v } } : { ...c, vignette: v });

export function VignetteSection({ ids }: { ids: string[] }) {
  const live = useEdl((s) => s.live)!;
  const drag = useRef<Vignette | null>(null);
  const first = live.clips.find((c) => ids.includes(c.id));
  if (!first) return null;
  const v = vigOf(first);
  const cur = v ?? VIGNETTE_DEFAULT;
  const all = (fn: (v: Vignette | undefined) => Vignette | undefined) => (e: Edl) => ({ ...e, clips: e.clips.map((c) => (ids.includes(c.id) ? withVig(c, fn(vigOf(c))) : c)) });
  const slider = (k: keyof Vignette, label: string, min: number, max: number) => (
    <label key={k} className="grid grid-cols-[70px_1fr_40px] items-center gap-1.5 text-[12px] text-ink-2">
      {label}
      <input
        type="range"
        min={min}
        max={max}
        step={0.01}
        value={cur[k]}
        onChange={(e) => {
          drag.current = { ...cur, [k]: Number(e.target.value) };
          preview(all(() => drag.current!));
        }}
        onPointerUp={() => drag.current && apply(all(() => drag.current!), 'Vignette')}
        className="w-full accent-[var(--color-gold,#d4a72c)]"
        aria-label={`Vignette ${label}`}
      />
      <span className="text-right font-mono text-[11px]">{Math.round(cur[k] * 100)}</span>
    </label>
  );
  return (
    <Section
      title={`Vignette${vignetteOn(v) || vignetteAnimated(first) ? ' · on' : ''}${vignetteAnimated(first) ? ' · animated' : ''}`}
      right={
        <button onClick={() => apply(all((x) => (vignetteOn(x) ? undefined : VIGNETTE_DEFAULT)), vignetteOn(v) ? 'Remove vignette' : 'Add vignette')} className="text-[11px] text-ink-3 underline hover:text-ink" data-testid="vignette-toggle">
          {vignetteOn(v) || vignetteAnimated(first) ? 'Remove' : 'Add'}
        </button>
      }
    >
      {(vignetteOn(v) || vignetteAnimated(first)) && ids.length === 1 && (
        <>
          <PropRow c={first} p="vig_amount" />
          <PropRow c={first} p="vig_size" />
          <PropRow c={first} p="vig_softness" />
          <p className="text-[10px] text-ink-3">Positive darkens the edges, negative brightens them. ◆ keyframes it (e.g. close in on the subject).</p>
        </>
      )}
      {vignetteOn(v) && ids.length > 1 && (
        <>
          {slider('amount', 'Amount', -1, 1)}
          {slider('size', 'Size', 0.2, 1.5)}
          {slider('softness', 'Softness', 0, 1)}
          <p className="text-[10px] text-ink-3">Positive darkens the edges, negative brightens them.</p>
        </>
      )}
    </Section>
  );
}

// ── Colour wheels / HSL / LUT ────────────────────────────────────────────────
/** Edit a grade field on every id (live while dragging, one undo step on release). */
const gradeEdit = (ids: string[], fn: (g: Grade) => Partial<Grade>) => (e: Edl) => ({ ...e, clips: e.clips.map((c) => (ids.includes(c.id) ? withGrade(c, fn(gradeOf(c))) : c)) });

function WheelPad({ w, label, onLive, onCommit }: { w: Wheel; label: string; onLive(w: Wheel): void; onCommit(w: Wheel): void }) {
  const ref = useRef<HTMLDivElement>(null);
  const R = 42;
  const drag = (ev: React.PointerEvent) => {
    ev.preventDefault();
    const box = ref.current!.getBoundingClientRect();
    const at = (m: { clientX: number; clientY: number }, fine: boolean) => {
      let x = (m.clientX - box.left - box.width / 2) / R;
      let y = (m.clientY - box.top - box.height / 2) / R;
      if (fine) (x *= 0.3), (y *= 0.3);
      const d = Math.hypot(x, y);
      if (d > 1) (x /= d), (y /= d);
      return { ...w, x: Math.round(x * 1000) / 1000, y: Math.round(y * 1000) / 1000 };
    };
    let cur = at(ev, ev.shiftKey);
    onLive(cur);
    const move = (m: PointerEvent) => onLive((cur = at(m, m.shiftKey)));
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      onCommit(cur);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  const [lr, lg, lb] = wheelRgb({ ...w, l: 0 });
  return (
    <div className="flex flex-col items-center gap-1" data-testid={`wheel-${label}`}>
      <span className="text-[11px] text-ink-2">{label}</span>
      <div
        ref={ref}
        onPointerDown={drag}
        onDoubleClick={() => onCommit({ x: 0, y: 0, l: w.l })}
        className="relative cursor-crosshair touch-none rounded-full border border-line"
        style={{ width: R * 2, height: R * 2, background: 'radial-gradient(circle, #777 0%, transparent 70%), conic-gradient(from 0deg, #ff3b30, #ffcc00, #34c759, #32ade6, #007aff, #af52de, #ff3b30)' }}
        title="Drag the dot to tint; Shift for fine moves; double-click to reset"
      >
        <span
          className="pointer-events-none absolute h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow"
          style={{ left: R + w.x * R, top: R + w.y * R, background: `rgb(${[lr, lg, lb].map((v) => Math.round(128 + v * 100)).join(',')})` }}
        />
      </div>
      <input
        type="range"
        min={-1}
        max={1}
        step={0.01}
        value={w.l}
        onChange={(e) => onLive({ ...w, l: Number(e.target.value) })}
        onPointerUp={(e) => onCommit({ ...w, l: Number((e.target as HTMLInputElement).value) })}
        onDoubleClick={() => onCommit({ ...w, l: 0 })}
        className="w-[84px] accent-[var(--color-gold,#d4a72c)]"
        aria-label={`${label} brightness`}
        title="Brightness of this range (double-click to reset)"
      />
    </div>
  );
}

export function WheelsSection({ ids }: { ids: string[] }) {
  const live = useEdl((s) => s.live)!;
  const playhead = useEdl((s) => s.playhead);
  const first = live.clips.find((c) => ids.includes(c.id));
  if (!first) return null;
  const relOf = (c: Clip) => Math.max(0, Math.min(c.duration, playhead - c.start));
  const inside = playhead >= first.start - 1e-3 && playhead <= first.start + first.duration + 1e-3;
  const rel = relOf(first);
  const wh = wheelsAt(first, rel);
  const anyOn = !wheelsNeutral(gradeOf(first).wheels) || wheelsAnimated(first);
  // set all three values of a wheel on every selected clip (a keyframe at the playhead when animated)
  const setW = (k: WheelId, w: Wheel) => (e: Edl) => ({
    ...e,
    clips: e.clips.map((c) => (ids.includes(c.id) ? wheelKeys(k).reduce((acc, p, i) => setProp(acc, p, relOf(c), [w.x, w.y, w.l][i]), c) : c)),
  });
  return (
    <Section
      title={`Colour wheels${anyOn ? ' · on' : ''}${wheelsAnimated(first) ? ' · animated' : ''}`}
      right={
        anyOn ? (
          <button onClick={() => apply((e) => ({ ...e, clips: e.clips.map((c) => (ids.includes(c.id) ? withGrade(resetProps(c, WHEEL_KEYS), { wheels: undefined }) : c)) }), 'Reset wheels')} className="flex items-center gap-1 text-[11px] text-ink-3 hover:text-ink">
            <RotateCcw size={11} /> Reset
          </button>
        ) : undefined
      }
    >
      <div className="flex justify-between">
        {WHEELS.map((k) => {
          const keys = wheelKeys(k);
          const onKey = keys.some((p) => keyframeAt(first, p, rel));
          const anim = keys.some((p) => animated(first, p));
          const times = [...new Set(keys.flatMap((p) => keyframes(first, p).map((x) => first.start + x.t)))].sort((a, b) => a - b);
          const prev = [...times].reverse().find((x) => x < playhead - 1e-3);
          const next = times.find((x) => x > playhead + 1e-3);
          const jump = (t?: number) => t != null && (setPlaying(false), setPlayhead(t));
          return (
            <div key={k} className="flex flex-col items-center gap-0.5">
              <WheelPad label={WHEEL_LABEL[k]} w={wh[k] ?? { x: 0, y: 0, l: 0 }} onLive={(w) => preview(setW(k, w))} onCommit={(w) => apply(setW(k, w), `${WHEEL_LABEL[k]} wheel${anim ? ' keyframe' : ''}`)} />
              {ids.length === 1 && (
                <span className="flex items-center">
                  <button onClick={() => jump(prev)} disabled={prev == null} className="text-ink-3 hover:text-ink disabled:opacity-20" title="Previous keyframe">
                    <ChevronLeft size={13} />
                  </button>
                  <button
                    disabled={!inside}
                    onClick={() =>
                      apply(
                        (e) => ({ ...e, clips: e.clips.map((c) => (c.id === first.id ? keys.reduce((acc, p) => (!!keyframeAt(acc, p, rel) === onKey ? toggleKeyframe(acc, p, rel) : acc), c) : c)) }),
                        onKey ? 'Remove wheel keyframe' : 'Add wheel keyframe',
                      )
                    }
                    className={cx('grid h-5 w-5 place-items-center rounded', onKey ? 'text-gold' : anim ? 'text-gold/60 hover:text-gold' : 'text-ink-3 hover:text-ink', !inside && 'opacity-30')}
                    title={onKey ? 'Remove the keyframe here' : 'Keyframe this wheel here (then move the playhead and drag again to animate)'}
                    aria-label={`${WHEEL_LABEL[k]} keyframe`}
                  >
                    <Diamond size={12} fill={onKey ? 'currentColor' : 'none'} />
                  </button>
                  <button onClick={() => jump(next)} disabled={next == null} className="text-ink-3 hover:text-ink disabled:opacity-20" title="Next keyframe">
                    <ChevronRight size={13} />
                  </button>
                </span>
              )}
            </div>
          );
        })}
      </div>
      <p className="text-[10px] text-ink-3">Shadows (lift), midtones (gamma) and highlights (gain): drag a dot towards a colour to tint that range. ◆ keyframes a wheel, so the grade can change over a shot.</p>
    </Section>
  );
}

export function HslSection({ ids }: { ids: string[] }) {
  const live = useEdl((s) => s.live)!;
  const [band, setBand] = useState<HslBand>('red');
  const drag = useRef<HslShift | null>(null);
  const playhead = useEdl((s) => s.playhead);
  const first = live.clips.find((c) => ids.includes(c.id));
  if (!first) return null;
  const hsl = hslAt(first, Math.max(0, Math.min(first.duration, playhead - first.start))) ?? {};
  const cur = hsl[band] ?? { h: 0, s: 0, l: 0 };
  const gradeEditH = (_ids: string[], fn: (h: Hsl) => Hsl) => snapEdit(ids, 'hsl', playhead, fn);
  const set = (v: HslShift) => (h: Hsl) => ({ ...h, [band]: v });
  const info = HSL_BANDS.find((b) => b.id === band)!;
  return (
    <Section
      title={`HSL${hslNeutral(hsl) && !snapAnimated(first, 'hsl') ? '' : ' · on'}${snapAnimated(first, 'hsl') ? ' · animated' : ''}`}
      right={
        <span className="flex items-center gap-1">
          {ids.length === 1 && <SnapKeys c={first} kind="hsl" />}
          {!hslNeutral(hsl) || snapAnimated(first, 'hsl') ? (
            <button
              onClick={() => apply((e) => ({ ...e, clips: e.clips.map((c) => (ids.includes(c.id) ? withGrade({ ...c, snaps: { ...(c.snaps ?? {}), hsl: undefined } }, { hsl: undefined }) : c)) }), 'Reset HSL')}
              className="flex items-center gap-1 text-[11px] text-ink-3 hover:text-ink"
            >
              <RotateCcw size={11} /> Reset
            </button>
          ) : null}
        </span>
      }
    >
      <div className="flex justify-between">
        {HSL_BANDS.map((b) => {
          const on = !!hsl[b.id] && (hsl[b.id]!.h || hsl[b.id]!.s || hsl[b.id]!.l);
          return (
            <button
              key={b.id}
              onClick={() => setBand(b.id)}
              title={b.label}
              className={cx('relative h-6 w-6 rounded-full border-2', band === b.id ? 'border-white' : 'border-transparent')}
              style={{ background: b.swatch }}
              data-testid={`hsl-${b.id}`}
            >
              {on ? <span className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-white" /> : null}
            </button>
          );
        })}
      </div>
      {(['h', 's', 'l'] as const).map((k) => (
        <label key={k} className="grid grid-cols-[70px_1fr_36px] items-center gap-1.5 text-[12px] text-ink-2">
          {info.label} {k === 'h' ? 'hue' : k === 's' ? 'sat.' : 'light'}
          <input
            type="range"
            min={-1}
            max={1}
            step={0.01}
            value={cur[k]}
            onChange={(e) => {
              drag.current = { ...cur, [k]: Number(e.target.value) };
              preview(gradeEditH(ids, set(drag.current)));
            }}
            onPointerUp={() => drag.current && apply(gradeEditH(ids, set(drag.current)), `HSL ${info.label}`)}
            onDoubleClick={() => apply(gradeEditH(ids, set({ ...cur, [k]: 0 })), `HSL ${info.label}`)}
            className="w-full accent-[var(--color-gold,#d4a72c)]"
            aria-label={`${info.label} ${k}`}
          />
          <span className="text-right font-mono text-[11px]">{Math.round(cur[k] * 100)}</span>
        </label>
      ))}
      <p className="text-[10px] text-ink-3">Change one colour only: e.g. make the greens deeper, turn the sky more teal.</p>
    </Section>
  );
}

export function LutSection({ ids }: { ids: string[] }) {
  const live = useEdl((s) => s.live)!;
  const qc = useQueryClient();
  const luts = useQuery({ queryKey: ['assets', 'lut'], queryFn: () => api.assets('lut') });
  const file = useRef<HTMLInputElement>(null);
  const [err, setErr] = useState<string | null>(null);
  const drag = useRef<number | null>(null);
  const first = live.clips.find((c) => ids.includes(c.id));
  if (!first) return null;
  const cur = gradeOf(first).lut;
  const pick = (src: string | null, name?: string) =>
    apply(gradeEdit(ids, (g) => ({ lut: src ? { src, name, intensity: g.lut?.intensity ?? 1 } : undefined })), src ? `LUT: ${name}` : 'Remove LUT');
  const importLut = async (f: File) => {
    setErr(null);
    try {
      const a = await api.uploadAsset(f, 'lut');
      await qc.invalidateQueries({ queryKey: ['assets', 'lut'] });
      pick(a.url, a.name);
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  return (
    <Section title={`LUT${cur ? ` · ${cur.name ?? 'on'}` : ''}`}>
      <div className="flex gap-1.5">
        <select
          value={cur?.src ?? ''}
          onChange={(e) => {
            const a = luts.data?.find((x) => x.url === e.target.value);
            pick(e.target.value || null, a?.name);
          }}
          className="field h-7 flex-1 px-1 text-[12px]"
          aria-label="LUT"
        >
          <option value="">None</option>
          {luts.data?.map((a) => (
            <option key={a.id} value={a.url}>
              {a.name}
            </option>
          ))}
        </select>
        <Button size="sm" onClick={() => file.current?.click()}>
          Import .cube
        </Button>
        <input
          ref={file}
          type="file"
          accept=".cube"
          className="hidden"
          data-testid="lut-input"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) importLut(f);
          }}
        />
      </div>
      {cur && (
        <label className="grid grid-cols-[70px_1fr_36px] items-center gap-1.5 text-[12px] text-ink-2">
          Intensity
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={cur.intensity}
            onChange={(e) => {
              drag.current = Number(e.target.value);
              preview(gradeEdit(ids, (g) => ({ lut: g.lut ? { ...g.lut, intensity: drag.current! } : undefined })));
            }}
            onPointerUp={() => drag.current != null && apply(gradeEdit(ids, (g) => ({ lut: g.lut ? { ...g.lut, intensity: drag.current! } : undefined })), 'LUT intensity')}
            className="w-full accent-[var(--color-gold,#d4a72c)]"
            aria-label="LUT intensity"
          />
          <span className="text-right font-mono text-[11px]">{Math.round(cur.intensity * 100)}</span>
        </label>
      )}
      {err && <p className="text-[11px] text-rec">{err}</p>}
      <p className="text-[10px] text-ink-3">Any .cube LUT (1D or 3D), e.g. camera log-to-Rec.709 or film looks. Applied after the other colour settings.</p>
    </Section>
  );
}

/** ◀ ◆ ▶ for snapshot keyframes (curves / HSL) of one clip at the playhead. */
function SnapKeys({ c, kind }: { c: Clip; kind: SnapKind }) {
  const playhead = useEdl((s) => s.playhead);
  const inside = playhead >= c.start - 1e-3 && playhead <= c.start + c.duration + 1e-3;
  const rel = Math.max(0, Math.min(c.duration, playhead - c.start));
  const on = !!snapAt(c, kind, rel);
  const anim = snapAnimated(c, kind);
  const times = snapsOf(c, kind).map((x) => c.start + x.t);
  const prev = [...times].reverse().find((x) => x < playhead - 1e-3);
  const next = times.find((x) => x > playhead + 1e-3);
  const jump = (t?: number) => t != null && (setPlaying(false), setPlayhead(t));
  return (
    <span className="flex items-center">
      <button onClick={() => jump(prev)} disabled={prev == null} className="text-ink-3 hover:text-ink disabled:opacity-20" title="Previous keyframe">
        <ChevronLeft size={13} />
      </button>
      <button
        disabled={!inside}
        onClick={() => apply(edit(c.id, (x) => toggleSnap(x, kind, rel)), on ? 'Remove keyframe' : 'Add keyframe')}
        className={cx('grid h-5 w-5 place-items-center rounded', on ? 'text-gold' : anim ? 'text-gold/60 hover:text-gold' : 'text-ink-3 hover:text-ink', !inside && 'opacity-30')}
        title={on ? 'Remove the keyframe here' : `Keyframe the whole ${kind === 'hsl' ? 'HSL' : 'curves'} setting here, then change it elsewhere to animate`}
        aria-label={`${kind} keyframe`}
      >
        <Diamond size={12} fill={on ? 'currentColor' : 'none'} />
      </button>
      <button onClick={() => jump(next)} disabled={next == null} className="text-ink-3 hover:text-ink disabled:opacity-20" title="Next keyframe">
        <ChevronRight size={13} />
      </button>
    </span>
  );
}
/** Edit curves / HSL on every id at the playhead: a snapshot when animated, otherwise the setting. */
const snapEdit =
  <K extends SnapKind>(ids: string[], kind: K, playhead: number, fn: (cur: K extends 'hsl' ? Hsl : Curves) => K extends 'hsl' ? Hsl : Curves) =>
  (e: Edl) => ({
    ...e,
    clips: e.clips.map((c) => {
      if (!ids.includes(c.id)) return c;
      const rel = Math.max(0, Math.min(c.duration, playhead - c.start));
      const cur = (kind === 'hsl' ? hslAt(c, rel) : curvesAt(c, rel)) ?? {};
      const next = fn(cur as never);
      if (snapAnimated(c, kind)) return setSnap(c, kind, rel, next as never);
      return kind === 'hsl' ? withGrade(c, { hsl: hslNeutral(next as Hsl) ? undefined : (next as Hsl) }) : withCurves(c, next as Curves);
    }),
  });
