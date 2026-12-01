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
import { WHEEL_LABEL, WHEELS, type Wheel, type WheelId, type Wheels } from './lut';

/** Colour-wheel properties: <wheel>_<x|y|l> (puck position and luminance). */
export const WHEEL_KEYS = ['lift_x', 'lift_y', 'lift_l', 'gamma_x', 'gamma_y', 'gamma_l', 'gain_x', 'gain_y', 'gain_l'] as const;
export type WheelKey = (typeof WHEEL_KEYS)[number];
export const wheelKeys = (w: WheelId) => [`${w}_x`, `${w}_y`, `${w}_l`] as WheelKey[];

export const PROPS = ['x', 'y', 'scale', 'rotation', 'opacity', 'volume', ...COLOR_KEYS, ...WHEEL_KEYS] as const;
export type Prop = (typeof PROPS)[number];
export const isColorProp = (p: Prop): p is ColorKey => (COLOR_KEYS as readonly string[]).includes(p);
export const isWheelProp = (p: Prop): p is WheelKey => (WHEEL_KEYS as readonly string[]).includes(p);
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
const withBase = (c: Clip, p: Prop, v: number): Clip => (isColorProp(p) ? withColor(c, p, v) : isWheelProp(p) ? withWheel(c, p, v) : { ...c, tf: { ...(c.tf ?? {}), [p]: v } });
export type Ease = 'linear' | 'ease' | 'hold';
export interface Keyframe {
  t: number; // seconds from the clip start
  v: number;
  ease?: Ease; // how to get from this keyframe to the next one
}

const colorRec = <T,>(f: (k: ColorKey) => T) => Object.fromEntries(COLOR_KEYS.map((k) => [k, f(k)])) as Record<ColorKey, T>;
const wheelRec = <T,>(f: (k: WheelKey) => T) => Object.fromEntries(WHEEL_KEYS.map((k) => [k, f(k)])) as Record<WheelKey, T>;
export const DEFAULTS: Record<Prop, number> = { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1, volume: 0, ...colorRec(() => 0), ...wheelRec(() => 0) };
export const LIMITS: Record<Prop, [number, number]> = {
  x: [-2, 2],
  y: [-2, 2],
  scale: [0.05, 8],
  rotation: [-3600, 3600],
  opacity: [0, 1],
  volume: [-60, 12],
  ...colorRec((k) => [COLOR_INFO[k].min, COLOR_INFO[k].max] as [number, number]),
  ...wheelRec(() => [-1, 1] as [number, number]),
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
  }
  return { ...out, kf, tf };
}

/** Every keyframe time of a clip (for the diamonds on the timeline and prev/next navigation). */
export function keyTimes(c: Clip): number[] {
  const s = new Set<number>();
  for (const p of PROPS) for (const k of keyframes(c, p)) s.add(k.t);
  return [...s].sort((a, b) => a - b);
}

/** When a clip is trimmed from the left by d seconds, its keyframes shift so animation stays on the same frames. */
export function shiftKeyframes(c: Clip, d: number): Clip {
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
