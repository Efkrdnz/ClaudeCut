import { wheelsFn, wheelsNeutral, type Wheels } from './lut';
/**
 * Colour adjustments (CapCut-style "Adjust"): exposure, brightness, contrast, saturation, hue, temperature,
 * tint, fade. All of them combine into ONE affine colour transform (3×3 matrix + offset, in 0..1 sRGB), so the
 * preview (SVG feColorMatrix) and the export (one ffmpeg colorchannelmixer pass, offsets through the alpha
 * column) compute exactly the same thing and only clip once.
 */
export interface ColorAdjust {
  exposure?: number; // stops, -2..2
  brightness?: number; // -1..1 (lift)
  contrast?: number; // -1..1
  saturation?: number; // -1..1 (-1 = black & white)
  hue?: number; // degrees, -180..180
  temperature?: number; // -1..1 (warm +)
  tint?: number; // -1..1 (magenta +, green −)
  fade?: number; // 0..1 (washed-out blacks)
}

export const COLOR_KEYS = ['exposure', 'brightness', 'contrast', 'saturation', 'hue', 'temperature', 'tint', 'fade'] as const;
export type ColorKey = (typeof COLOR_KEYS)[number];
export const COLOR_INFO: Record<ColorKey, { label: string; min: number; max: number; step: number; unit: string; scale: number }> = {
  exposure: { label: 'Exposure', min: -2, max: 2, step: 0.05, unit: 'EV', scale: 1 },
  brightness: { label: 'Brightness', min: -1, max: 1, step: 0.01, unit: '', scale: 100 },
  contrast: { label: 'Contrast', min: -1, max: 1, step: 0.01, unit: '', scale: 100 },
  saturation: { label: 'Saturation', min: -1, max: 1, step: 0.01, unit: '', scale: 100 },
  hue: { label: 'Hue', min: -180, max: 180, step: 1, unit: '°', scale: 1 },
  temperature: { label: 'Temperature', min: -1, max: 1, step: 0.01, unit: '', scale: 100 },
  tint: { label: 'Tint', min: -1, max: 1, step: 0.01, unit: '', scale: 100 },
  fade: { label: 'Fade', min: 0, max: 1, step: 0.01, unit: '', scale: 100 },
};

/** One-click looks (all expressible as adjustments, so they export exactly). */
export const COLOR_PRESETS: { id: string; label: string; adjust: ColorAdjust }[] = [
  { id: 'vivid', label: 'Vivid', adjust: { contrast: 0.15, saturation: 0.35 } },
  { id: 'warm', label: 'Warm', adjust: { temperature: 0.45, saturation: 0.1 } },
  { id: 'cool', label: 'Cool', adjust: { temperature: -0.45, tint: -0.05 } },
  { id: 'bw', label: 'B&W', adjust: { saturation: -1, contrast: 0.2 } },
  { id: 'sepia', label: 'Sepia', adjust: { saturation: -0.85, temperature: 0.7, fade: 0.1 } },
  { id: 'faded', label: 'Faded', adjust: { fade: 0.45, saturation: -0.25, contrast: -0.1 } },
  { id: 'punchy', label: 'Punchy', adjust: { contrast: 0.35, saturation: 0.2, brightness: -0.03 } },
  { id: 'dream', label: 'Dreamy', adjust: { brightness: 0.08, contrast: -0.2, saturation: -0.1, tint: 0.12, fade: 0.2 } },
  { id: 'night', label: 'Night', adjust: { exposure: -0.6, temperature: -0.6, saturation: -0.3 } },
  { id: 'gold', label: 'Golden', adjust: { temperature: 0.6, tint: 0.1, contrast: 0.1, exposure: 0.15 } },
];

export const isNeutral = (a?: ColorAdjust | null) => !a || COLOR_KEYS.every((k) => !a[k]);

/** Affine colour transform: out = m·rgb + o (m row-major 3×3). */
export interface Affine {
  m: number[];
  o: number[];
}
const I: Affine = { m: [1, 0, 0, 0, 1, 0, 0, 0, 1], o: [0, 0, 0] };
/** B after A. */
function then(a: Affine, b: Affine): Affine {
  const m = new Array(9).fill(0);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) for (let k = 0; k < 3; k++) m[r * 3 + c] += b.m[r * 3 + k] * a.m[k * 3 + c];
  const o = [0, 1, 2].map((r) => b.m[r * 3] * a.o[0] + b.m[r * 3 + 1] * a.o[1] + b.m[r * 3 + 2] * a.o[2] + b.o[r]);
  return { m, o };
}
const diag = (r: number, g: number, b: number, off = 0): Affine => ({ m: [r, 0, 0, 0, g, 0, 0, 0, b], o: [off, off, off] });

/** Combine the adjustments (order: exposure → white balance → contrast → brightness → saturation → hue → fade). */
export function colorAffine(a: ColorAdjust): Affine {
  let x = I;
  if (a.exposure) {
    const k = Math.pow(2, a.exposure);
    x = then(x, diag(k, k, k));
  }
  if (a.temperature || a.tint) {
    const t = a.temperature ?? 0;
    const n = a.tint ?? 0;
    x = then(x, diag(1 + 0.18 * t + 0.06 * n, 1 + 0.03 * t - 0.16 * n, 1 - 0.18 * t + 0.06 * n));
  }
  if (a.contrast) {
    const k = a.contrast >= 0 ? 1 + a.contrast : 1 + a.contrast * 0.8;
    x = then(x, diag(k, k, k, 0.5 * (1 - k)));
  }
  if (a.brightness) x = then(x, diag(1, 1, 1, a.brightness * 0.3));
  if (a.saturation) {
    // CSS saturate() matrix (Rec. 709 luma)
    const s = Math.max(0, 1 + a.saturation);
    x = then(x, {
      m: [0.213 + 0.787 * s, 0.715 - 0.715 * s, 0.072 - 0.072 * s, 0.213 - 0.213 * s, 0.715 + 0.285 * s, 0.072 - 0.072 * s, 0.213 - 0.213 * s, 0.715 - 0.715 * s, 0.072 + 0.928 * s],
      o: [0, 0, 0],
    });
  }
  if (a.hue) {
    // CSS hue-rotate() matrix
    const r = (a.hue * Math.PI) / 180;
    const c = Math.cos(r);
    const s = Math.sin(r);
    x = then(x, {
      m: [
        0.213 + c * 0.787 - s * 0.213, 0.715 - c * 0.715 - s * 0.715, 0.072 - c * 0.072 + s * 0.928,
        0.213 - c * 0.213 + s * 0.143, 0.715 + c * 0.285 + s * 0.14, 0.072 - c * 0.072 - s * 0.283,
        0.213 - c * 0.213 - s * 0.787, 0.715 - c * 0.715 + s * 0.715, 0.072 + c * 0.928 + s * 0.072,
      ],
      o: [0, 0, 0],
    });
  }
  if (a.fade) x = then(x, diag(1 - 0.3 * a.fade, 1 - 0.3 * a.fade, 1 - 0.3 * a.fade, 0.12 * a.fade));
  return x;
}

/** Apply to one 0..1 colour (tests, swatches). */
export function applyAffine(x: Affine, rgb: [number, number, number]): [number, number, number] {
  return [0, 1, 2].map((r) => Math.max(0, Math.min(1, x.m[r * 3] * rgb[0] + x.m[r * 3 + 1] * rgb[1] + x.m[r * 3 + 2] * rgb[2] + x.o[r]))) as [number, number, number];
}

const f4 = (n: number) => (Math.abs(n) < 1e-6 ? '0' : n.toFixed(4));
/** SVG feColorMatrix values (5×4). */
export function svgMatrix(x: Affine): string {
  return [0, 1, 2].map((r) => `${f4(x.m[r * 3])} ${f4(x.m[r * 3 + 1])} ${f4(x.m[r * 3 + 2])} 0 ${f4(x.o[r])}`).join(' ') + ' 0 0 0 1 0';
}
/** ffmpeg colorchannelmixer on an RGBA frame: offsets ride on the alpha column (a = 1 for opaque pixels). */
export function ffmpegMixer(x: Affine): string {
  return mixerPasses(x).map((p) => mixerPass(p)).join(',');
}
/** One colorchannelmixer pass (coefficients must be within ±2). `name` makes it addressable by sendcmd. */
export function mixerPass(x: Affine, name?: string): string {
  const ch = ['r', 'g', 'b'];
  return (
    `colorchannelmixer${name ? `@${name}` : ''}=` +
    ch.flatMap((out, r) => [`${out}r=${f4(x.m[r * 3])}`, `${out}g=${f4(x.m[r * 3 + 1])}`, `${out}b=${f4(x.m[r * 3 + 2])}`, `${out}a=${f4(x.o[r])}`]).join(':') +
    ':aa=1'
  );
}

// ── Curves ───────────────────────────────────────────────────────────────────
/** Points (x, y) in 0..1, per channel; the master curve applies after the channel curve. */
export interface Curves {
  master?: [number, number][];
  r?: [number, number][];
  g?: [number, number][];
  b?: [number, number][];
}
export const CURVE_CHANNELS = ['master', 'r', 'g', 'b'] as const;
export type CurveChannel = (typeof CURVE_CHANNELS)[number];

const isIdentityCurve = (p?: [number, number][]) => !p || p.length < 2 || p.every(([x, y]) => Math.abs(x - y) < 1e-4);
export const curvesNeutral = (c?: Curves | null) => !c || CURVE_CHANNELS.every((k) => isIdentityCurve(c[k]));
/** Curves and wheels together form the per-channel tone table. */
export const toneNeutral = (c?: Curves | null, w?: Wheels | null) => curvesNeutral(c) && wheelsNeutral(w);

/** Monotone cubic (Fritsch–Carlson) through the points: no overshoot. Returns f(x) for x in 0..1. */
export function curveFn(points?: [number, number][]): (x: number) => number {
  if (isIdentityCurve(points)) return (x) => x;
  const p = [...points!].sort((a, b) => a[0] - b[0]);
  if (p[0][0] > 0) p.unshift([0, p[0][1]]);
  if (p[p.length - 1][0] < 1) p.push([1, p[p.length - 1][1]]);
  const n = p.length;
  const xs = p.map((q) => q[0]);
  const ys = p.map((q) => q[1]);
  const d: number[] = [];
  for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / Math.max(1e-6, xs[i + 1] - xs[i]));
  const m: number[] = new Array(n);
  m[0] = d[0];
  m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) {
      m[i] = 0;
      m[i + 1] = 0;
      continue;
    }
    const a = m[i] / d[i];
    const b = m[i + 1] / d[i];
    const s = a * a + b * b;
    if (s > 9) {
      const t = 3 / Math.sqrt(s);
      m[i] = t * a * d[i];
      m[i + 1] = t * b * d[i];
    }
  }
  return (x: number) => {
    if (x <= xs[0]) return Math.max(0, Math.min(1, ys[0]));
    if (x >= xs[n - 1]) return Math.max(0, Math.min(1, ys[n - 1]));
    let i = 0;
    while (i < n - 2 && x > xs[i + 1]) i++;
    const h = xs[i + 1] - xs[i];
    const t = (x - xs[i]) / h;
    const t2 = t * t;
    const t3 = t2 * t;
    const y = (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * m[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * m[i + 1];
    return Math.max(0, Math.min(1, y));
  };
}

export const LUT_N = 256;
/**
 * Per-channel tone table (LUT_N entries each): master curve(channel curve(wheels(x))). Preview and export both
 * use exactly these.
 */
export function curvesLut(c: Curves, w?: Wheels): { r: number[]; g: number[]; b: number[] } {
  const M = curveFn(c.master);
  const make = (ch: [number, number][] | undefined, i: number) => {
    const f = curveFn(ch);
    const lgg = wheelsFn(w, i);
    return Array.from({ length: LUT_N }, (_, k) => Math.round(M(f(lgg(k / (LUT_N - 1)))) * 1e5) / 1e5);
  };
  return { r: make(c.r, 0), g: make(c.g, 1), b: make(c.b, 2) };
}
/** A tone table as a .cube 1D LUT. */
export function cubeFromTable(l: { r: number[]; g: number[]; b: number[] }): string {
  const lines = [`LUT_1D_SIZE ${l.r.length}`];
  for (let i = 0; i < l.r.length; i++) lines.push(`${l.r[i].toFixed(5)} ${l.g[i].toFixed(5)} ${l.b[i].toFixed(5)}`);
  return lines.join('\n') + '\n';
}
/** .cube 1D LUT for ffmpeg's lut1d. */
export function cube1d(c: Curves, w?: Wheels): string {
  const l = curvesLut(c, w);
  const lines = [`LUT_1D_SIZE ${LUT_N}`];
  for (let i = 0; i < LUT_N; i++) lines.push(`${l.r[i].toFixed(5)} ${l.g[i].toFixed(5)} ${l.b[i].toFixed(5)}`);
  return lines.join('\n') + '\n';
}
export const CURVE_PRESETS: { id: string; label: string; curves: Curves }[] = [
  { id: 's', label: 'S-curve', curves: { master: [[0, 0], [0.25, 0.18], [0.75, 0.84], [1, 1]] } },
  { id: 'soft', label: 'Soft', curves: { master: [[0, 0.06], [0.5, 0.52], [1, 0.95]] } },
  { id: 'matte', label: 'Matte', curves: { master: [[0, 0.12], [0.3, 0.3], [1, 0.97]] } },
  { id: 'bright', label: 'Lift mids', curves: { master: [[0, 0], [0.45, 0.58], [1, 1]] } },
  { id: 'teal', label: 'Teal & orange', curves: { r: [[0, 0], [0.5, 0.52], [1, 1]], g: [[0, 0.02], [1, 0.98]], b: [[0, 0.1], [0.5, 0.47], [1, 0.9]] } },
];

// ── Vignette ─────────────────────────────────────────────────────────────────
export interface Vignette {
  amount: number; // -1..1: dark edges (+) or light edges (−)
  size: number; // 0.2..1.5: where it starts (1 = edge of the ellipse touching the frame sides)
  softness: number; // 0..1
}
export const VIGNETTE_DEFAULT: Vignette = { amount: 0.5, size: 0.75, softness: 0.5 };
export const vignetteOn = (v?: Vignette | null) => !!v && Math.abs(v.amount) > 0.005;
/** Inner/outer radius of the fade, in ellipse units (centre 0, frame side midpoints 1). */
export function vignetteRadii(v: Vignette) {
  const r0 = Math.max(0, v.size - v.softness * 0.6);
  const r1 = Math.max(r0 + 0.02, v.size + v.softness * 0.6);
  return { r0, r1 };
}
/** Strength (0..1) of the vignette at ellipse distance d. */
export function vignetteAt(v: Vignette, d: number): number {
  const { r0, r1 } = vignetteRadii(v);
  const s = Math.max(0, Math.min(1, (d - r0) / (r1 - r0)));
  return Math.abs(v.amount) * s * s * (3 - 2 * s);
}

// ── ffmpeg colour mixer within its ±2 range ──────────────────────────────────
/**
 * Split M·x + o into passes whose coefficients fit colorchannelmixer's ±2 range: (M/k) then ×k. Exact, because
 * clipping between the passes happens exactly where the single transform would clip.
 */
export function mixerPasses(x: Affine): Affine[] {
  const big = Math.max(...x.m.map(Math.abs), ...x.o.map(Math.abs));
  if (big <= 2) return [x];
  const k = Math.min(2, big / 2);
  const first = { m: x.m.map((v) => v / k), o: x.o.map((v) => v / k) };
  return [...mixerPasses(first), { m: [k, 0, 0, 0, k, 0, 0, 0, k], o: [0, 0, 0] }];
}
