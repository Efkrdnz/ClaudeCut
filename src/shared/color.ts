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
  const ch = ['r', 'g', 'b'];
  return (
    'colorchannelmixer=' +
    ch.flatMap((out, r) => [`${out}r=${f4(x.m[r * 3])}`, `${out}g=${f4(x.m[r * 3 + 1])}`, `${out}b=${f4(x.m[r * 3 + 2])}`, `${out}a=${f4(x.o[r])}`]).join(':') +
    ':aa=1'
  );
}
