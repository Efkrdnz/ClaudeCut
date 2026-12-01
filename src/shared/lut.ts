/**
 * Colour operations that mix channels: HSL per colour band, imported .cube LUTs. They are baked into one 3D LUT
 * (N³ grid, red fastest) that the preview applies with WebGL (trilinear) and the export with ffmpeg lut3d
 * (trilinear), so both read the same table. Also: colour wheels (lift / gamma / gain), which are per-channel and
 * fold into the 1D tone table (see color.ts).
 */

// ── Colour wheels ────────────────────────────────────────────────────────────
export interface Wheel {
  x: number; // -1..1 position of the colour puck
  y: number;
  l: number; // -1..1 luminance
}
export interface Wheels {
  lift?: Wheel; // shadows
  gamma?: Wheel; // midtones
  gain?: Wheel; // highlights
}
export const WHEELS = ['lift', 'gamma', 'gain'] as const;
export type WheelId = (typeof WHEELS)[number];
export const WHEEL_LABEL: Record<WheelId, string> = { lift: 'Shadows', gamma: 'Midtones', gain: 'Highlights' };
const wheelOn = (w?: Wheel) => !!w && (Math.abs(w.x) > 1e-3 || Math.abs(w.y) > 1e-3 || Math.abs(w.l) > 1e-3);
export const wheelsNeutral = (w?: Wheels | null) => !w || WHEELS.every((k) => !wheelOn(w[k]));

/** Puck position → per-channel push (hue from the angle, strength from the distance). 0° = red, at the top. */
export function wheelRgb(w: Wheel): [number, number, number] {
  const r = Math.min(1, Math.hypot(w.x, w.y));
  if (r < 1e-4) return [w.l, w.l, w.l];
  const a = Math.atan2(w.x, -w.y); // 0 at the top, clockwise
  const v = [0, 1, 2].map((i) => Math.cos(a - (i * 2 * Math.PI) / 3));
  return v.map((c) => w.l + r * c) as [number, number, number];
}

/** Lift / gamma / gain for one channel (index 0..2) as a function of x in 0..1. */
export function wheelsFn(w: Wheels | undefined, ch: number): (x: number) => number {
  if (wheelsNeutral(w)) return (x) => x;
  const lift = w!.lift ? wheelRgb(w!.lift)[ch] * 0.25 : 0;
  const gam = w!.gamma ? wheelRgb(w!.gamma)[ch] : 0;
  const gain = w!.gain ? wheelRgb(w!.gain)[ch] * 0.5 : 0;
  const p = 1 / Math.max(0.2, 1 + gam * 0.6);
  return (x) => {
    let v = x + lift * (1 - x); // lift moves the blacks, leaves white
    v = Math.max(0, v) ** p; // gamma bends the mids
    v = v * (1 + gain); // gain scales the whites
    return Math.max(0, Math.min(1, v));
  };
}

// ── HSL per colour band ──────────────────────────────────────────────────────
export const HSL_BANDS = [
  { id: 'red', label: 'Red', hue: 0, swatch: '#ff3b30' },
  { id: 'orange', label: 'Orange', hue: 30, swatch: '#ff9500' },
  { id: 'yellow', label: 'Yellow', hue: 60, swatch: '#ffcc00' },
  { id: 'green', label: 'Green', hue: 120, swatch: '#34c759' },
  { id: 'aqua', label: 'Aqua', hue: 180, swatch: '#32ade6' },
  { id: 'blue', label: 'Blue', hue: 225, swatch: '#007aff' },
  { id: 'purple', label: 'Purple', hue: 270, swatch: '#af52de' },
  { id: 'magenta', label: 'Magenta', hue: 315, swatch: '#ff2d92' },
] as const;
export type HslBand = (typeof HSL_BANDS)[number]['id'];
export interface HslShift {
  h: number; // -1..1 → ±30° hue shift
  s: number; // -1..1 saturation
  l: number; // -1..1 lightness
}
export type Hsl = Partial<Record<HslBand, HslShift>>;
export const hslNeutral = (h?: Hsl | null) => !h || Object.values(h).every((v) => !v || (Math.abs(v.h) < 1e-3 && Math.abs(v.s) < 1e-3 && Math.abs(v.l) < 1e-3));

function rgb2hsl(r: number, g: number, b: number): [number, number, number] {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max - min < 1e-6) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}
function hsl2rgb(h: number, s: number, l: number): [number, number, number] {
  if (s < 1e-6) return [l, l, l];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const f = (t: number) => {
    t = ((t % 1) + 1) % 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  const hh = h / 360;
  return [f(hh + 1 / 3), f(hh), f(hh - 1 / 3)];
}

/** HSL adjustment of one colour. Neutral greys are left alone (weights fade in with saturation). */
export function applyHsl(hsl: Hsl, rgb: [number, number, number]): [number, number, number] {
  const [h, s, l] = rgb2hsl(...rgb);
  if (s < 1e-4) return rgb;
  // Smooth weights to the two nearest band centres
  let dh = 0;
  let ds = 0;
  let dl = 0;
  let wsum = 0;
  for (let i = 0; i < HSL_BANDS.length; i++) {
    const a = HSL_BANDS[i].hue;
    const b = HSL_BANDS[(i + 1) % HSL_BANDS.length].hue + (i === HSL_BANDS.length - 1 ? 360 : 0);
    const hx = h < a ? h + 360 : h;
    if (hx < a || hx > b) continue;
    const u = (hx - a) / (b - a);
    const sm = u * u * (3 - 2 * u);
    const A = hsl[HSL_BANDS[i].id];
    const B = hsl[HSL_BANDS[(i + 1) % HSL_BANDS.length].id];
    for (const [band, w] of [
      [A, 1 - sm],
      [B, sm],
    ] as const) {
      if (!band) continue;
      dh += band.h * w;
      ds += band.s * w;
      dl += band.l * w;
    }
    wsum = 1;
    break;
  }
  if (!wsum) return rgb;
  const k = Math.min(1, s / 0.15); // fade in from grey
  const nh = h + dh * 30 * k;
  const ns = Math.max(0, Math.min(1, s * (1 + ds * k)));
  const nl = Math.max(0, Math.min(1, l + dl * 0.25 * k * s));
  return hsl2rgb(nh, ns, nl);
}

// ── .cube LUTs ───────────────────────────────────────────────────────────────
export interface CubeLut {
  kind: '1d' | '3d';
  size: number;
  data: Float32Array; // rgb triples; 3D: index = r + g·N + b·N²
  min: [number, number, number];
  max: [number, number, number];
  title?: string;
}

/** Parse an Adobe/Resolve .cube file (1D or 3D). Throws with a readable message. */
export function parseCube(text: string): CubeLut {
  let size = 0;
  let kind: '1d' | '3d' | null = null;
  let min: [number, number, number] = [0, 0, 0];
  let max: [number, number, number] = [1, 1, 1];
  let title: string | undefined;
  const vals: number[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const up = line.toUpperCase();
    if (up.startsWith('TITLE')) title = line.slice(5).trim().replace(/^"|"$/g, '');
    else if (up.startsWith('LUT_3D_SIZE')) (kind = '3d'), (size = parseInt(line.split(/\s+/)[1], 10));
    else if (up.startsWith('LUT_1D_SIZE')) (kind = '1d'), (size = parseInt(line.split(/\s+/)[1], 10));
    else if (up.startsWith('DOMAIN_MIN')) min = line.split(/\s+/).slice(1, 4).map(Number) as [number, number, number];
    else if (up.startsWith('DOMAIN_MAX')) max = line.split(/\s+/).slice(1, 4).map(Number) as [number, number, number];
    else if (/^[-+\d.]/.test(line)) {
      const p = line.split(/\s+/).map(Number);
      if (p.length >= 3 && p.slice(0, 3).every(Number.isFinite)) vals.push(p[0], p[1], p[2]);
    }
  }
  if (!kind || !size) throw new Error('Not a .cube LUT (no LUT_3D_SIZE / LUT_1D_SIZE line).');
  if (kind === '3d' && (size < 2 || size > 129)) throw new Error(`Unsupported 3D LUT size ${size}.`);
  const need = kind === '3d' ? size * size * size * 3 : size * 3;
  if (vals.length < need) throw new Error(`The LUT is incomplete: ${vals.length / 3} of ${need / 3} entries.`);
  return { kind, size, data: Float32Array.from(vals.slice(0, need)), min, max, title };
}

/** Look up a colour in a parsed LUT (trilinear for 3D, linear per channel for 1D). */
export function sampleCube(l: CubeLut, rgb: [number, number, number]): [number, number, number] {
  const n = l.size;
  const t = rgb.map((v, i) => Math.max(0, Math.min(1, (v - l.min[i]) / Math.max(1e-6, l.max[i] - l.min[i]))) * (n - 1));
  if (l.kind === '1d') {
    return [0, 1, 2].map((c) => {
      const i0 = Math.floor(t[c]);
      const i1 = Math.min(n - 1, i0 + 1);
      const f = t[c] - i0;
      return l.data[i0 * 3 + c] * (1 - f) + l.data[i1 * 3 + c] * f;
    }) as [number, number, number];
  }
  const [x, y, z] = t;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const z0 = Math.floor(z);
  const x1 = Math.min(n - 1, x0 + 1);
  const y1 = Math.min(n - 1, y0 + 1);
  const z1 = Math.min(n - 1, z0 + 1);
  const fx = x - x0;
  const fy = y - y0;
  const fz = z - z0;
  const at = (i: number, j: number, k: number, c: number) => l.data[(i + j * n + k * n * n) * 3 + c];
  return [0, 1, 2].map((c) => {
    const c00 = at(x0, y0, z0, c) * (1 - fx) + at(x1, y0, z0, c) * fx;
    const c10 = at(x0, y1, z0, c) * (1 - fx) + at(x1, y1, z0, c) * fx;
    const c01 = at(x0, y0, z1, c) * (1 - fx) + at(x1, y0, z1, c) * fx;
    const c11 = at(x0, y1, z1, c) * (1 - fx) + at(x1, y1, z1, c) * fx;
    const c0 = c00 * (1 - fy) + c10 * fy;
    const c1 = c01 * (1 - fy) + c11 * fy;
    return Math.max(0, Math.min(1, c0 * (1 - fz) + c1 * fz));
  }) as [number, number, number];
}

// ── Baking ───────────────────────────────────────────────────────────────────
export const BAKE_N = 33;
/** Grid of animated 3D tables (a Hald CLUT of level 5 = 25³, streamed to ffmpeg's haldclut). */
export const HALD_LEVEL = 5;
export const HALD_N = HALD_LEVEL * HALD_LEVEL;
/** A baked N³ table (N = level²) as Hald CLUT pixels (rgb24, red fastest: the same order as bake3d). */
export function haldBytes(data: Float32Array): Uint8Array {
  const out = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i++) out[i] = Math.round(Math.max(0, Math.min(1, data[i])) * 255);
  return out;
}
/** HSL, then the imported LUT (blended with `intensity`), as one N³ table (red fastest). */
export function bake3d(o: { hsl?: Hsl; lut?: CubeLut | null; intensity?: number }, n = BAKE_N): Float32Array {
  const out = new Float32Array(n * n * n * 3);
  const k = Math.max(0, Math.min(1, o.intensity ?? 1));
  let i = 0;
  for (let b = 0; b < n; b++)
    for (let g = 0; g < n; g++)
      for (let r = 0; r < n; r++) {
        let c: [number, number, number] = [r / (n - 1), g / (n - 1), b / (n - 1)];
        if (o.hsl && !hslNeutral(o.hsl)) c = applyHsl(o.hsl, c);
        if (o.lut && k > 0) {
          const m = sampleCube(o.lut, c);
          c = [c[0] + (m[0] - c[0]) * k, c[1] + (m[1] - c[1]) * k, c[2] + (m[2] - c[2]) * k];
        }
        out[i++] = c[0];
        out[i++] = c[1];
        out[i++] = c[2];
      }
  return out;
}
/** A baked table as a .cube file (for ffmpeg lut3d). */
export function cube3d(data: Float32Array, n = BAKE_N): string {
  const lines = [`LUT_3D_SIZE ${n}`];
  for (let i = 0; i < data.length; i += 3) lines.push(`${data[i].toFixed(5)} ${data[i + 1].toFixed(5)} ${data[i + 2].toFixed(5)}`);
  return lines.join('\n') + '\n';
}
