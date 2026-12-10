/**
 * Clip transforms and keyframes (CapCut-style): position, scale, rotation, opacity, volume, plus fades.
 * Values are stored per clip: a base value (`tf`) or keyframes (`kf`, clip-relative seconds). The preview
 * reads them with `propAt`; the export turns keyframes into piecewise ffmpeg expressions with `kfExpr`.
 *
 * Position x/y is the offset of the layer's centre from where it normally sits, as a fraction of the frame
 * (x 0.1 = 10 % of the width to the right). Scale 1 = normal size. Rotation in degrees. Opacity 0..1.
 * Volume in dB (audio).
 */
import type { Clip } from './edl';
import { COLOR_INFO, COLOR_KEYS, type ColorAdjust, type ColorKey } from './color';
import { HSL_BANDS, WHEEL_LABEL, WHEELS, type Hsl, type Wheel, type WheelId, type Wheels } from './lut';
import { curvesLut, VIGNETTE_DEFAULT, type Curves, type Vignette } from './color';
import { gradeOf, withGrade, type Grade } from './grade';
import { shiftShape } from './matte';

/** Colour-wheel properties: <wheel>_<x|y|l> (puck position and luminance). */
export const WHEEL_KEYS = ['lift_x', 'lift_y', 'lift_l', 'gamma_x', 'gamma_y', 'gamma_l', 'gain_x', 'gain_y', 'gain_l'] as const;
export type WheelKey = (typeof WHEEL_KEYS)[number];
export const wheelKeys = (w: WheelId) => [`${w}_x`, `${w}_y`, `${w}_l`] as WheelKey[];

export const PROPS = ['x', 'y', 'scale', 'rotation', 'opacity', 'volume', ...COLOR_KEYS, ...WHEEL_KEYS, 'vig_amount', 'vig_size', 'vig_softness'] as const;
export type Prop = (typeof PROPS)[number];
export const isColorProp = (p: Prop): p is ColorKey => (COLOR_KEYS as readonly string[]).includes(p);
export const isWheelProp = (p: Prop): p is WheelKey => (WHEEL_KEYS as readonly string[]).includes(p);
type VigKey = 'vig_amount' | 'vig_size' | 'vig_softness';
const isVigProp = (p: Prop): p is VigKey => p === 'vig_amount' || p === 'vig_size' || p === 'vig_softness';
const vigBase = (c: Clip): Vignette => (c.fx?.type === 'adjust' ? c.fx.vignette : c.vignette) ?? { ...VIGNETTE_DEFAULT, amount: 0 };
function withVigProp(c: Clip, p: VigKey, v: number | undefined): Clip {
  const next = { ...vigBase(c), [p.slice(4)]: v ?? (p === 'vig_amount' ? 0 : VIGNETTE_DEFAULT[p.slice(4) as keyof Vignette]) } as Vignette;
  if (c.fx?.type === 'adjust') return { ...c, fx: { ...c.fx, vignette: next } };
  return { ...c, vignette: next };
}
const wheelsBase = (c: Clip): Wheels => (c.fx?.type === 'adjust' ? c.fx.wheels : c.wheels) ?? {};
function withWheel(c: Clip, p: WheelKey, v: number | undefined): Clip {
  const [w, k] = p.split('_') as [WheelId, 'x' | 'y' | 'l'];
  const cur: Wheel = { x: 0, y: 0, l: 0, ...(wheelsBase(c)[w] ?? {}) };
  const next: Wheels = { ...wheelsBase(c), [w]: { ...cur, [k]: v ?? 0 } };
  if (c.fx?.type === 'adjust') return { ...c, fx: { ...c.fx, wheels: next } };
  return { ...c, wheels: next };
}
const colorBase = (c: Clip): ColorAdjust => (c.fx?.type === 'adjust' ? c.fx.color : c.color) ?? {};
/** Write a colour base value where it lives (the clip's colour, or the adjustment layer's). */
function withColor(c: Clip, p: ColorKey, v: number | undefined): Clip {
  const next = { ...colorBase(c), [p]: v };
  if (!v) delete next[p];
  if (c.fx?.type === 'adjust') return { ...c, fx: { ...c.fx, color: next } };
  return { ...c, color: Object.keys(next).length ? next : undefined };
}
const withBase = (c: Clip, p: Prop, v: number): Clip =>
  isColorProp(p) ? withColor(c, p, v) : isWheelProp(p) ? withWheel(c, p, v) : isVigProp(p) ? withVigProp(c, p, v) : { ...c, tf: { ...(c.tf ?? {}), [p]: v } };
export type Ease = 'linear' | 'ease' | 'hold';
export interface Keyframe {
  t: number; // seconds from the clip start
  v: number;
  ease?: Ease; // how to get from this keyframe to the next one
}

const colorRec = <T,>(f: (k: ColorKey) => T) => Object.fromEntries(COLOR_KEYS.map((k) => [k, f(k)])) as Record<ColorKey, T>;
const wheelRec = <T,>(f: (k: WheelKey) => T) => Object.fromEntries(WHEEL_KEYS.map((k) => [k, f(k)])) as Record<WheelKey, T>;
export const DEFAULTS: Record<Prop, number> = { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1, volume: 0, ...colorRec(() => 0), ...wheelRec(() => 0), vig_amount: 0, vig_size: 0.75, vig_softness: 0.5 };
export const LIMITS: Record<Prop, [number, number]> = {
  x: [-2, 2],
  y: [-2, 2],
  scale: [0.05, 8],
  rotation: [-3600, 3600],
  opacity: [0, 1],
  volume: [-60, 12],
  ...colorRec((k) => [COLOR_INFO[k].min, COLOR_INFO[k].max] as [number, number]),
  ...wheelRec(() => [-1, 1] as [number, number]),
  vig_amount: [-1, 1],
  vig_size: [0.2, 1.5],
  vig_softness: [0, 1],
};
export const LABELS: Record<Prop, string> = {
  x: 'Position X',
  y: 'Position Y',
  scale: 'Scale',
  rotation: 'Rotation',
  opacity: 'Opacity',
  volume: 'Volume',
  ...colorRec((k) => COLOR_INFO[k].label),
  ...wheelRec((k) => `${WHEEL_LABEL[k.split('_')[0] as WheelId]} ${k.endsWith('_l') ? 'brightness' : 'colour'}`),
  vig_amount: 'Amount',
  vig_size: 'Size',
  vig_softness: 'Softness',
};

const clampP = (p: Prop, v: number) => Math.max(LIMITS[p][0], Math.min(LIMITS[p][1], v));
const EPS = 1 / 60;

export const easeFn = (e: Ease | undefined, u: number) => (e === 'hold' ? 0 : e === 'ease' ? u * u * (3 - 2 * u) : u);

/** Value of a keyframed property at clip-relative time rel. */
export function kfAt(kfs: Keyframe[], rel: number): number {
  if (!kfs.length) return NaN;
  if (rel <= kfs[0].t) return kfs[0].v;
  const last = kfs[kfs.length - 1];
  if (rel >= last.t) return last.v;
  for (let i = 0; i < kfs.length - 1; i++) {
    const a = kfs[i];
    const b = kfs[i + 1];
    if (rel >= a.t && rel < b.t) {
      const u = (rel - a.t) / Math.max(1e-6, b.t - a.t);
      return a.v + (b.v - a.v) * easeFn(a.ease, u);
    }
  }
  return last.v;
}

export const keyframes = (c: Clip, p: Prop): Keyframe[] => (c.kf?.[p] ?? []) as Keyframe[];
export const animated = (c: Clip, p: Prop) => keyframes(c, p).length > 0;
export function baseValue(c: Clip, p: Prop): number {
  if (isColorProp(p)) return colorBase(c)[p] ?? 0;
  if (isWheelProp(p)) {
    const [w, k] = p.split('_') as [WheelId, 'x' | 'y' | 'l'];
    return wheelsBase(c)[w]?.[k] ?? 0;
  }
  if (isVigProp(p)) return vigBase(c)[p.slice(4) as keyof Vignette];
  return (c.tf?.[p as keyof NonNullable<Clip['tf']>] ?? DEFAULTS[p]) as number;
}

/** The colour wheels at clip-relative time (keyframes over the base wheels). */
export function wheelsAt(c: Clip, rel: number): Wheels {
  const out: Wheels = {};
  for (const w of WHEELS) {
    const [x, y, l] = wheelKeys(w).map((k) => propAt(c, k, rel));
    if (x || y || l) out[w] = { x, y, l };
  }
  return out;
}
export const wheelsAnimated = (c: Clip) => WHEEL_KEYS.some((k) => animated(c, k));

/** All colour values at clip-relative time (keyframes over the base colour). */
export function colorAt(c: Clip, rel: number): ColorAdjust {
  const out: ColorAdjust = {};
  for (const k of COLOR_KEYS) {
    const v = propAt(c, k, rel);
    if (v) out[k] = v;
  }
  return out;
}
export const colorAnimated = (c: Clip) => COLOR_KEYS.some((k) => animated(c, k));

/** A property's value at clip-relative time (keyframes win over the base value). */
export function propAt(c: Clip, p: Prop, rel: number): number {
  const k = keyframes(c, p);
  return k.length ? kfAt(k, rel) : baseValue(c, p);
}

/** Fade multiplier (0..1) for opacity/volume at clip-relative time. */
export function fadeAt(c: Clip, rel: number): number {
  let f = 1;
  if (c.fadeIn && c.fadeIn > 0) f = Math.min(f, Math.max(0, rel / c.fadeIn));
  if (c.fadeOut && c.fadeOut > 0) f = Math.min(f, Math.max(0, (c.duration - rel) / c.fadeOut));
  return f;
}

/** All transform values of a clip at clip-relative time. */
export function transformAt(c: Clip, rel: number) {
  return {
    x: propAt(c, 'x', rel),
    y: propAt(c, 'y', rel),
    scale: propAt(c, 'scale', rel),
    rotation: propAt(c, 'rotation', rel),
    opacity: propAt(c, 'opacity', rel) * fadeAt(c, rel),
  };
}

export const hasTransform = (c: Clip) =>
  (['x', 'y', 'scale', 'rotation', 'opacity'] as Prop[]).some((p) => animated(c, p) || baseValue(c, p) !== DEFAULTS[p]) || !!c.fadeIn || !!c.fadeOut;

const sortK = (k: Keyframe[]) => [...k].sort((a, b) => a.t - b.t);
const r4 = (n: number) => Math.round(n * 10000) / 10000;

/**
 * Set a property at clip-relative time. If it is animated, this adds/updates the keyframe there
 * (like CapCut); otherwise it changes the base value.
 */
export function setProp(c: Clip, p: Prop, rel: number, v: number): Clip {
  v = r4(clampP(p, v));
  const k = keyframes(c, p);
  if (!k.length) return withBase(c, p, v);
  const t = r4(Math.max(0, Math.min(c.duration, rel)));
  const i = k.findIndex((x) => Math.abs(x.t - t) < EPS);
  const next = i >= 0 ? k.map((x, j) => (j === i ? { ...x, v } : x)) : sortK([...k, { t, v, ease: k[0]?.ease ?? 'ease' }]);
  return { ...c, kf: { ...(c.kf ?? {}), [p]: next } };
}

export const keyframeAt = (c: Clip, p: Prop, rel: number) => keyframes(c, p).find((x) => Math.abs(x.t - rel) < EPS) ?? null;

/** ◆ button: add a keyframe with the current value at rel, or remove the one that is there. */
export function toggleKeyframe(c: Clip, p: Prop, rel: number): Clip {
  const k = keyframes(c, p);
  const t = r4(Math.max(0, Math.min(c.duration, rel)));
  const hit = k.findIndex((x) => Math.abs(x.t - t) < EPS);
  if (hit >= 0) {
    const rest = k.filter((_, j) => j !== hit);
    // Removing the last keyframe keeps its value as the base value.
    if (!rest.length) {
      const kf = { ...(c.kf ?? {}) };
      delete kf[p];
      return withBase({ ...c, kf }, p, k[hit].v);
    }
    return { ...c, kf: { ...(c.kf ?? {}), [p]: rest } };
  }
  const v = propAt(c, p, t);
  return { ...c, kf: { ...(c.kf ?? {}), [p]: sortK([...k, { t, v: r4(v), ease: 'ease' }]) } };
}

/** Set the easing of every keyframe of a property. */
export const setEase = (c: Clip, p: Prop, ease: Ease): Clip => ({ ...c, kf: { ...(c.kf ?? {}), [p]: keyframes(c, p).map((x) => ({ ...x, ease })) } });

/** Remove all keyframes and base values of the given properties. */
export function resetProps(c: Clip, props: readonly Prop[]): Clip {
  const kf = { ...(c.kf ?? {}) };
  const tf = { ...(c.tf ?? {}) };
  let out: Clip = c;
  for (const p of props) {
    delete kf[p];
    delete tf[p];
    if (isColorProp(p)) out = withColor(out, p, undefined);
    if (isWheelProp(p)) out = withWheel(out, p, undefined);
    if (isVigProp(p)) out = withVigProp(out, p, undefined);
  }
  return { ...out, kf, tf };
}

/** Every keyframe time of a clip (for the diamonds on the timeline and prev/next navigation). */
export function keyTimes(c: Clip): number[] {
  const s = new Set<number>();
  for (const p of PROPS) for (const k of keyframes(c, p)) s.add(k.t);
  for (const kind of ['curves', 'hsl'] as const) for (const k of c.snaps?.[kind] ?? []) s.add(k.t);
  return [...s].sort((a, b) => a - b);
}

/** When a clip is trimmed from the left by d seconds, its keyframes shift so animation stays on the same frames. */
export function shiftKeyframes(c0: Clip, d: number): Clip {
  const c1 = mapSnaps(c0, (t) => t - d);
  const c = c1.matte?.shapes.some((s) => s.keys || s.track) ? { ...c1, matte: { ...c1.matte, shapes: c1.matte.shapes.map((s) => shiftShape(s, -d)) } } : c1;
  if (!c.kf) return c;
  const kf: NonNullable<Clip['kf']> = {};
  for (const p of PROPS) {
    const k = keyframes(c, p);
    if (k.length) kf[p] = k.map((x) => ({ ...x, t: r4(x.t - d) }));
  }
  return { ...c, kf };
}

const n6 = (n: number) => (Math.abs(n) < 1e-9 ? '0' : n.toFixed(6).replace(/\.?0+$/, ''));

/**
 * ffmpeg expression for a property: piecewise over keyframes, in variable `tv` (default "t") offset by `off`
 * seconds (so the same keyframes work in clip time or timeline time). `map` converts the value (e.g. to pixels).
 */
export function kfExpr(kfs: Keyframe[], map: (v: number) => number = (v) => v, off = 0, tv = 't'): string {
  if (!kfs.length) return '0';
  const T = off ? `(${tv}-${n6(off)})` : tv;
  let expr = n6(map(kfs[kfs.length - 1].v));
  for (let i = kfs.length - 2; i >= 0; i--) {
    const a = kfs[i];
    const b = kfs[i + 1];
    const va = map(a.v);
    const vb = map(b.v);
    const span = Math.max(1e-6, b.t - a.t);
    const u = `((${T}-${n6(a.t)})/${n6(span)})`;
    const e = a.ease === 'hold' ? '0' : a.ease === 'ease' ? `(${u}*${u}*(3-2*${u}))` : u;
    const seg = va === vb ? n6(va) : `${n6(va)}+(${n6(vb - va)})*${e}`;
    expr = `if(lt(${T},${n6(b.t)}),${seg},${expr})`;
  }
  return `if(lt(${T},${n6(kfs[0].t)}),${n6(map(kfs[0].v))},${expr})`;
}

/** Expression for a property whether animated or not. */
export const propExpr = (c: Clip, p: Prop, map: (v: number) => number = (v) => v, off = 0, tv = 't') =>
  animated(c, p) ? kfExpr(keyframes(c, p), map, off, tv) : n6(map(baseValue(c, p)));

// ── Text styling ──
/** Bundled fonts: label (also the CSS family in the app) → family name libass sees in the export. */
/** em = (OS/2 winAscent + winDescent) / unitsPerEm: libass sizes by that, the canvas by the em. */
export const FONT_LIST: { label: string; ass: string; em: number; bold?: boolean }[] = [
  { label: 'Inter ExtraBold', ass: 'Inter ExtraBold', em: 1.21 },
  { label: 'Inter Bold', ass: 'Inter', em: 1.21, bold: true },
  { label: 'Anton', ass: 'Anton', em: 1.733 },
  { label: 'Bebas Neue', ass: 'Bebas Neue', em: 1.3 },
  { label: 'Bangers', ass: 'Bangers', em: 1.757 },
  { label: 'Luckiest Guy', ass: 'Luckiest Guy', em: 1.226 },
  { label: 'Titan One', ass: 'Titan One', em: 1.145 },
  { label: 'Bungee', ass: 'Bungee', em: 2.574 },
  { label: 'Archivo Black', ass: 'Archivo Black', em: 1.347 },
  { label: 'Rubik Mono One', ass: 'Rubik Mono One', em: 1.238 },
  { label: 'Poppins Black', ass: 'Poppins', em: 1.762 },
  { label: 'Righteous', ass: 'Righteous', em: 1.242 },
  { label: 'Permanent Marker', ass: 'Permanent Marker', em: 1.427 },
  { label: 'Pacifico', ass: 'Pacifico', em: 1.935 },
  { label: 'Lobster', ass: 'Lobster', em: 1.49 },
  { label: 'Shrikhand', ass: 'Shrikhand', em: 1.458 },
  { label: 'Caveat Brush', ass: 'Caveat Brush', em: 1.26 },
  { label: 'Abril Fatface', ass: 'Abril Fatface', em: 1.349 },
  { label: 'DM Serif Display', ass: 'DM Serif Display', em: 1.371 },
  { label: 'Press Start 2P', ass: 'Press Start 2P', em: 1.374 },
  { label: 'Special Elite', ass: 'Special Elite', em: 1.0 },
  { label: 'Creepster', ass: 'Creepster', em: 1.169 },
];
export const FONTS = FONT_LIST.map((f) => f.label);
export const assFont = (label: string) => FONT_LIST.find((f) => f.label === label) ?? FONT_LIST[0];
export interface TextStyle {
  font: string;
  size: number; // px at the export size
  color: string;
  stroke: string;
  strokeWidth: number;
  bg: string; // '' = no box
  align: 'left' | 'center' | 'right';
}
export const TEXT_DEFAULT: TextStyle = { font: 'Inter ExtraBold', size: 96, color: '#ffffff', stroke: '#000000', strokeWidth: 6, bg: '', align: 'center' };
/** Free text (a clip with a text style) sits at the frame centre unless moved; legacy titles keep their slot. */
export const textStyleOf = (c: Clip): TextStyle | null => (c.textStyle ? { ...TEXT_DEFAULT, ...c.textStyle } : null);

// ── Vignette keyframes (plain numbers) ──────────────────────────────────────
export const VIG_KEYS = ['vig_amount', 'vig_size', 'vig_softness'] as const;

// ── Snapshot keyframes: a whole curves / HSL setting at a time, blended between ──
export type SnapKind = 'curves' | 'hsl';
type SnapVal = { curves: Curves; hsl: Hsl };
export interface Snap<T> {
  t: number;
  v: T;
  ease?: Ease;
}
export const snapsOf = <K extends SnapKind>(c: Clip, k: K): Snap<SnapVal[K]>[] => ((c.snaps?.[k] ?? []) as Snap<SnapVal[K]>[]);
export const snapAnimated = (c: Clip, k: SnapKind) => snapsOf(c, k).length > 0;
export const snapAt = (c: Clip, k: SnapKind, rel: number) => snapsOf(c, k).find((s) => Math.abs(s.t - rel) < EPS) ?? null;

/** The two snapshots around rel and how far between them (eased). */
function snapSpan<T>(list: Snap<T>[], rel: number): { a: Snap<T>; b: Snap<T>; u: number } {
  if (rel <= list[0].t) return { a: list[0], b: list[0], u: 0 };
  const last = list[list.length - 1];
  if (rel >= last.t) return { a: last, b: last, u: 0 };
  for (let i = 0; i < list.length - 1; i++) {
    if (rel >= list[i].t && rel < list[i + 1].t) {
      const u = (rel - list[i].t) / Math.max(1e-6, list[i + 1].t - list[i].t);
      return { a: list[i], b: list[i + 1], u: easeFn(list[i].ease ?? 'ease', u) };
    }
  }
  return { a: last, b: last, u: 0 };
}

/** HSL at clip-relative time (band values blended between snapshots). */
export function hslAt(c: Clip, rel: number): Hsl | undefined {
  const list = snapsOf(c, 'hsl');
  if (!list.length) return gradeOf(c).hsl;
  const { a, b, u } = snapSpan(list, rel);
  if (a === b || u === 0) return a.v;
  const out: Hsl = {};
  for (const band of HSL_BANDS.map((x) => x.id)) {
    const p = a.v[band] ?? { h: 0, s: 0, l: 0 };
    const q = b.v[band] ?? { h: 0, s: 0, l: 0 };
    out[band] = { h: p.h + (q.h - p.h) * u, s: p.s + (q.s - p.s) * u, l: p.l + (q.l - p.l) * u };
  }
  return out;
}
/** Curves to show / edit at rel (the nearer snapshot; blending happens on the tone table). */
export function curvesAt(c: Clip, rel: number): Curves | undefined {
  const list = snapsOf(c, 'curves');
  if (!list.length) return gradeOf(c).curves;
  const { a, b, u } = snapSpan(list, rel);
  return u < 0.5 ? a.v : b.v;
}
/** The per-channel tone table at rel: curves (blended between snapshots) after the wheels at rel. */
export function toneTableAt(c: Clip, rel: number): { r: number[]; g: number[]; b: number[] } {
  const wh = wheelsAnimated(c) ? wheelsAt(c, rel) : gradeOf(c).wheels;
  const list = snapsOf(c, 'curves');
  if (!list.length) return curvesLut(gradeOf(c).curves ?? {}, wh);
  const { a, b, u } = snapSpan(list, rel);
  const A = curvesLut(a.v ?? {}, wh);
  if (a === b || u === 0) return A;
  const B = curvesLut(b.v ?? {}, wh);
  const mix = (p: number[], q: number[]) => p.map((v, i) => Math.round((v + (q[i] - v) * u) * 1e5) / 1e5);
  return { r: mix(A.r, B.r), g: mix(A.g, B.g), b: mix(A.b, B.b) };
}
export const toneAnimated = (c: Clip) => wheelsAnimated(c) || snapAnimated(c, 'curves');

/** Change curves / HSL at rel: a snapshot there if animated, otherwise the clip's setting. */
export function setSnap<K extends SnapKind>(c: Clip, k: K, rel: number, v: SnapVal[K]): Clip {
  const list = snapsOf(c, k);
  if (!list.length) return withGrade(c, { [k]: v } as Partial<Grade>);
  const t = r4(Math.max(0, Math.min(c.duration, rel)));
  const i = list.findIndex((s) => Math.abs(s.t - t) < EPS);
  const next = i >= 0 ? list.map((s, j) => (j === i ? { ...s, v } : s)) : [...list, { t, v, ease: list[0]?.ease ?? 'ease' }].sort((p, q) => p.t - q.t);
  return { ...c, snaps: { ...(c.snaps ?? {}), [k]: next } };
}
/** ◆ for curves / HSL: add a snapshot of the current setting at rel, or remove the one there. */
export function toggleSnap(c: Clip, k: SnapKind, rel: number): Clip {
  const list = snapsOf(c, k);
  const t = r4(Math.max(0, Math.min(c.duration, rel)));
  const hit = list.findIndex((s) => Math.abs(s.t - t) < EPS);
  if (hit >= 0) {
    const rest = list.filter((_, j) => j !== hit);
    const snaps = { ...(c.snaps ?? {}), [k]: rest.length ? rest : undefined };
    const out = { ...c, snaps };
    return rest.length ? out : withGrade(out, { [k]: list[hit].v } as Partial<Grade>);
  }
  const cur = k === 'hsl' ? hslAt(c, t) ?? {} : curvesAt(c, t) ?? {};
  return { ...c, snaps: { ...(c.snaps ?? {}), [k]: [...list, { t, v: cur, ease: 'ease' as Ease }].sort((p, q) => p.t - q.t) } };
}
/** Shift / stretch snapshot times (trim, speed). */
export function mapSnaps(c: Clip, f: (t: number) => number): Clip {
  if (!c.snaps) return c;
  const out: NonNullable<Clip['snaps']> = {};
  for (const k of ['curves', 'hsl'] as const) {
    const list = c.snaps[k];
    if (list?.length) (out as Record<string, unknown>)[k] = list.map((s) => ({ ...s, t: r4(f(s.t)) }));
  }
  return { ...c, snaps: out };
}

/** Vignette at rel (keyframed values over the clip's vignette). */
export function vignetteAt(c: Clip, rel: number): Vignette | undefined {
  const base = gradeOf(c).vignette;
  if (!VIG_KEYS.some((k) => animated(c, k))) return base;
  const v = { amount: propAt(c, 'vig_amount', rel), size: propAt(c, 'vig_size', rel), softness: propAt(c, 'vig_softness', rel) };
  return Math.abs(v.amount) > 0.001 ? v : undefined;
}
export const vignetteAnimated = (c: Clip) => VIG_KEYS.some((k) => animated(c, k));

/** Split support: add a snapshot at rel holding the value there (HSL exactly; curves the nearer snapshot). */
export function pinSnaps(c: Clip, rel: number): Clip {
  let out = c;
  if (snapAnimated(c, 'hsl') && !snapAt(c, 'hsl', rel)) out = { ...out, snaps: { ...(out.snaps ?? {}), hsl: [...snapsOf(c, 'hsl'), { t: r4(rel), v: hslAt(c, rel) ?? {}, ease: 'ease' as Ease }].sort((p, q) => p.t - q.t) } };
  if (snapAnimated(c, 'curves') && !snapAt(c, 'curves', rel)) out = { ...out, snaps: { ...(out.snaps ?? {}), curves: [...snapsOf(c, 'curves'), { t: r4(rel), v: curvesAt(c, rel) ?? {}, ease: 'ease' as Ease }].sort((p, q) => p.t - q.t) } };
  return out;
}
