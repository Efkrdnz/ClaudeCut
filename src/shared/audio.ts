// Mixer settings → ffmpeg audio chain for new takes. The same settings drive the Web Audio
// monitoring graph in the Studio, so what you hear is close to what the take gets.

export type NoiseLevel = 'off' | 'low' | 'medium' | 'high';
export type EqPreset = 'flat' | 'presence' | 'warm' | 'bright';

export interface MixerSettings {
  micDeviceId: string | null;
  muted: boolean;
  lowCut: boolean; // 80 Hz high-pass
  noise: NoiseLevel;
  eq: EqPreset;
  limiter: boolean;
  ceilingDb: number; // e.g. -1
  enhance: boolean; // "Enhance new takes (studio sound)"
  strength: number; // 0..100
}

export const DEFAULT_MIXER: MixerSettings = {
  micDeviceId: null,
  muted: false,
  lowCut: true,
  noise: 'medium',
  eq: 'flat',
  limiter: true,
  ceilingDb: -1,
  enhance: true,
  strength: 50,
};

export const EQ_BANDS: Record<EqPreset, { f: number; g: number; type: 'peaking' | 'highshelf' | 'lowshelf' }[]> = {
  flat: [],
  presence: [{ f: 3000, g: 3, type: 'peaking' }],
  warm: [
    { f: 200, g: 2, type: 'lowshelf' },
    { f: 6000, g: -2, type: 'highshelf' },
  ],
  bright: [{ f: 8000, g: 3, type: 'highshelf' }],
};

const NOISE_NR: Record<NoiseLevel, number> = { off: 0, low: 6, medium: 12, high: 20 };

export const dbToLinear = (db: number) => Math.pow(10, db / 20);

/** ffmpeg -af chain, or '' when nothing applies. */
export function buildAudioChain(m: MixerSettings): string {
  const f: string[] = [];
  if (m.lowCut) f.push('highpass=f=80');
  if (m.noise !== 'off') f.push(`afftdn=nr=${NOISE_NR[m.noise]}:nf=-40`);
  for (const b of EQ_BANDS[m.eq]) {
    if (b.type === 'peaking') f.push(`equalizer=f=${b.f}:t=q:w=1:g=${b.g}`);
    else f.push(`${b.type === 'highshelf' ? 'highshelf' : 'lowshelf'}=f=${b.f}:g=${b.g}`);
  }
  if (m.enhance && m.strength > 0) {
    const s = Math.max(0, Math.min(100, m.strength)) / 100;
    f.push(`acompressor=threshold=${(-18 - s * 10).toFixed(1)}dB:ratio=${(2 + s * 4).toFixed(1)}:attack=5:release=80:makeup=${(1 + s * 2).toFixed(1)}`);
    if (s >= 0.4) f.push('deesser=i=0.4');
    f.push(`loudnorm=I=-16:TP=${Math.min(-0.5, m.ceilingDb).toFixed(1)}:LRA=11`);
  }
  if (m.limiter) f.push(`alimiter=limit=${dbToLinear(m.ceilingDb).toFixed(3)}:level=false`);
  return f.join(',');
}

// ── Camera looks: preview via CSS/SVG, applied at export via ffmpeg ──────────

export type LookPreset = 'natural' | 'golden_hour' | 'cool_studio' | 'punchy' | 'mono';
export const LOOKS: Record<LookPreset, { label: string; css: string; ffmpeg: string }> = {
  natural: { label: 'Natural', css: '', ffmpeg: '' },
  golden_hour: {
    label: 'Golden hour',
    css: 'sepia(0.22) saturate(1.18) brightness(1.03) hue-rotate(-6deg)',
    ffmpeg: 'colorbalance=rs=0.06:gs=0.02:bs=-0.08:rm=0.05:bm=-0.05,eq=saturation=1.15:brightness=0.02',
  },
  cool_studio: {
    label: 'Cool studio',
    css: 'saturate(0.95) hue-rotate(6deg) contrast(1.05)',
    ffmpeg: 'colorbalance=rs=-0.05:bs=0.06,eq=contrast=1.05:saturation=0.95',
  },
  punchy: { label: 'Punchy', css: 'contrast(1.12) saturate(1.25)', ffmpeg: 'eq=contrast=1.12:saturation=1.25' },
  mono: { label: 'Mono', css: 'grayscale(1) contrast(1.1)', ffmpeg: 'hue=s=0,eq=contrast=1.1' },
};

export type ColorProfile = 'rec709' | 'srgb' | 'bmd_film';
export const COLOR_PROFILES: Record<ColorProfile, string> = {
  rec709: 'Rec.709 (standard)',
  srgb: 'sRGB (webcam)',
  bmd_film: 'BMD Film → Rec.709',
};

/** White balance / exposure from Auto Chart, as per-channel gains. */
export interface ColorCorrection {
  r: number;
  g: number;
  b: number;
  exposure: number; // multiplier
}
export const NO_CORRECTION: ColorCorrection = { r: 1, g: 1, b: 1, exposure: 1 };

/**
 * Auto Chart: given the average RGB (0..255) of a neutral reference area (grey card / white wall /
 * whole frame), compute gains that make it neutral grey at a target brightness.
 */
export function autoChart(avg: { r: number; g: number; b: number }, targetLuma = 118): ColorCorrection {
  const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
  const grey = (avg.r + avg.g + avg.b) / 3 || 1;
  const luma = 0.2126 * avg.r + 0.7152 * avg.g + 0.0722 * avg.b || 1;
  const r3 = (n: number) => Math.round(n * 1000) / 1000;
  return {
    r: r3(clamp(grey / (avg.r || 1), 0.6, 1.6)),
    g: r3(clamp(grey / (avg.g || 1), 0.6, 1.6)),
    b: r3(clamp(grey / (avg.b || 1), 0.6, 1.6)),
    exposure: r3(clamp(targetLuma / luma, 0.6, 1.8)),
  };
}

export function correctionToFfmpeg(c: ColorCorrection): string {
  if (c.r === 1 && c.g === 1 && c.b === 1 && c.exposure === 1) return '';
  const e = c.exposure;
  return `colorchannelmixer=rr=${(c.r * e).toFixed(3)}:gg=${(c.g * e).toFixed(3)}:bb=${(c.b * e).toFixed(3)}`;
}
