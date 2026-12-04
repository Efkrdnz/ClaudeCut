/**
 * Picture effects on the Effects lane (X1): while the clip is on the timeline, the picture underneath gets the
 * effect. The preview (canvas / WebGL) and the export (ffmpeg) use the same parameters.
 */
export const VFX = [
  { id: 'glitch', label: 'Glitch', hint: 'Strips jump sideways with colour fringes' },
  { id: 'rgb', label: 'RGB split', hint: 'Red and blue slide apart' },
  { id: 'vhs', label: 'VHS', hint: 'Old tape: colour bleed, scanlines, noise' },
  { id: 'grain', label: 'Film grain', hint: 'Moving film noise' },
  { id: 'blur', label: 'Blur', hint: 'Soft focus' },
  { id: 'pixelate', label: 'Pixelate', hint: 'Big square pixels' },
  { id: 'bw', label: 'Black & white', hint: 'Drains the colour' },
  { id: 'invert', label: 'Invert', hint: 'Negative colours' },
  { id: 'strobe', label: 'Strobe', hint: 'White flashes, 8 a second' },
  { id: 'mirror', label: 'Mirror', hint: 'Left half mirrored onto the right' },
  { id: 'leak', label: 'Light leak', hint: 'Soft drifting glows of colour, like film light leaks' },
  { id: 'burn', label: 'Film burn', hint: 'Hot white-orange blooms that flare up and burn out (great on cuts)' },
] as const;
export type VfxKind = (typeof VFX)[number]['id'];
export const VFX_IDS = VFX.map((v) => v.id) as [VfxKind, ...VfxKind[]];

/** Effects whose animation fades between the clean and the full effect (the rest change their strength directly). */
export const VFX_MIXED = new Set<VfxKind>(['invert', 'grain', 'vhs', 'mirror', 'strobe', 'pixelate']);
/** Pixel block size (output pixels) for pixelate at amount a. */
export const pixelBlock = (a: number, W: number) => Math.max(2, Math.round((0.01 + 0.07 * a) * W));
/** Blur radius (fraction of the width) at amount a. */
export const VFX_BLUR = 0.02;
export const STROBE_HZ = 8;
/** Glitch pattern number at clip time rel (changes 20 times a second). */
export const vfxTick = (rel: number) => Math.floor(Math.max(0, rel) * 20 + 1e-6);
/** VHS scanlines down the frame. */
export const VHS_LINES = 360;

// ── Animation: how the strength moves over the clip ─────────────────────────
export const VFX_ANIMS = [
  { id: 'steady', label: 'Steady' },
  { id: 'build', label: 'Build up' },
  { id: 'fade', label: 'Fade out' },
  { id: 'in-out', label: 'In & out' },
  { id: 'pulse', label: 'Pulse' },
  { id: 'flicker', label: 'Flicker' },
] as const;
export type VfxAnim = (typeof VFX_ANIMS)[number]['id'];
export const VFX_ANIM_IDS = VFX_ANIMS.map((a) => a.id) as [VfxAnim, ...VfxAnim[]];

const fract = (x: number) => x - Math.floor(x);
/** Strength multiplier 0..1 at clip time rel (dur = clip length, rate = pulses per second). */
export function vfxEnv(anim: VfxAnim | undefined, rel: number, dur: number, rate = 2, phase = 0): number {
  const p = Math.max(0, Math.min(1, rel / Math.max(1e-6, dur)));
  switch (anim ?? 'steady') {
    case 'build':
      return p * p * (3 - 2 * p);
    case 'fade':
      return 1 - p * p * (3 - 2 * p);
    case 'in-out':
      return Math.min(1, p / 0.25, (1 - p) / 0.25);
    case 'pulse':
      // a hit at the start of every beat, decaying
      return Math.exp(-fract((rel - phase) * rate) * 5);
    case 'flicker':
      // on/off at random, 12 times a second (same formula in the export)
      return fract(Math.sin(Math.floor(rel * 12 + 1e-6) * 91.345 + 3.1) * 43758.5453) < 0.55 ? 1 : 0.15;
    default:
      return 1;
  }
}
/** The same as an ffmpeg expression of clip time `r` (an expression). */
export function vfxEnvExpr(anim: VfxAnim | undefined, r: string, dur: number, rate = 2, phase = 0): string {
  const p = `clip((${r})/${dur.toFixed(4)},0,1)`;
  switch (anim ?? 'steady') {
    case 'build':
      return `(${p}*${p}*(3-2*${p}))`;
    case 'fade':
      return `(1-${p}*${p}*(3-2*${p}))`;
    case 'in-out':
      return `min(1,min(${p}/0.25,(1-${p})/0.25))`;
    case 'pulse': {
      const x = `((${r})-${phase.toFixed(4)})*${rate.toFixed(4)}`;
      return `exp(-(${x}-floor(${x}))*5)`;
    }
    case 'flicker': {
      const n = `floor((${r})*12+0.000001)*91.345+3.1`;
      return `if(lt(sin(${n})*43758.5453-floor(sin(${n})*43758.5453),0.55),1,0.15)`;
    }
    default:
      return '1';
  }
}

// ── Light leaks: soft drifting glows, screen-blended ─────────────────────────
export const LEAK_PALETTES = {
  warm: ['#ff5a1f', '#ffb03a', '#ff2d55'],
  golden: ['#ffc24a', '#ff8c1a', '#fff0b0'],
  pink: ['#ff4fa3', '#ff8fc8', '#b84dff'],
  blue: ['#3aa0ff', '#7ae0ff', '#5a4dff'],
  rainbow: ['#ff3b30', '#ffcc00', '#34c7ff'],
} as const;
export type LeakPalette = keyof typeof LEAK_PALETTES;
export const LEAK_IDS = Object.keys(LEAK_PALETTES) as [LeakPalette, ...LeakPalette[]];
/** Rendered small and scaled up (glows are soft), identically in the preview and the export. */
export const LEAK_W = 160;
export const LEAK_H = 90;
/** The three glows at time t: centre (fractions of the frame), radius (fraction of the width), colour. */
export function leakBlobs(t: number): { x: number; y: number; r: number }[] {
  return [
    { x: 0.15 + 0.3 * Math.sin(t * 0.7 + 0.5), y: 0.25 + 0.2 * Math.sin(t * 0.53 + 1.7), r: 0.45 },
    { x: 0.85 + 0.25 * Math.sin(t * 0.61 + 2.4), y: 0.7 + 0.25 * Math.sin(t * 0.47 + 0.3), r: 0.38 },
    { x: 0.5 + 0.45 * Math.sin(t * 0.37 + 4.1), y: 0.1 + 0.3 * Math.sin(t * 0.71 + 2.2), r: 0.3 },
  ];
}
/** ffmpeg (geq) expression of one colour channel of the leak layer at LEAK_W×LEAK_H; tt = clip-time expr, k = strength expr. */
export function leakChannelExpr(pal: LeakPalette, ch: 0 | 1 | 2, k: string, tt = 'T'): string {
  const cols = LEAK_PALETTES[pal].map((h) => parseInt(h.slice(1 + ch * 2, 3 + ch * 2), 16));
  const blobs = [
    [`(0.15+0.3*sin(${tt}*0.7+0.5))`, `(0.25+0.2*sin(${tt}*0.53+1.7))`, 0.45],
    [`(0.85+0.25*sin(${tt}*0.61+2.4))`, `(0.7+0.25*sin(${tt}*0.47+0.3))`, 0.38],
    [`(0.5+0.45*sin(${tt}*0.37+4.1))`, `(0.1+0.3*sin(${tt}*0.71+2.2))`, 0.3],
  ] as const;
  const terms = blobs.map(([x, y, r], i) => `${cols[i]}*exp(-(pow(X/W-${x},2)+pow((Y/H-${y})*H/W,2))/${(r * r * 0.5).toFixed(4)})`);
  return `min(255,(${terms.join('+')})*${k})`;
}
/** The same leak frame in JS (RGBA bytes, LEAK_W×LEAK_H) for the preview. */
export function leakFrame(pal: LeakPalette, t: number, k: number, out: Uint8ClampedArray) {
  const cols = LEAK_PALETTES[pal].map((h) => [1, 3, 5].map((o) => parseInt(h.slice(o, o + 2), 16)));
  const blobs = leakBlobs(t);
  const W = LEAK_W;
  const H = LEAK_H;
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      blobs.forEach((bl, i) => {
        const w = Math.exp(-((x / W - bl.x) ** 2 + ((y / H - bl.y) * (H / W)) ** 2) / (bl.r * bl.r * 0.5));
        r += cols[i][0] * w;
        g += cols[i][1] * w;
        b += cols[i][2] * w;
      });
      const j = (y * W + x) * 4;
      out[j] = Math.min(255, r * k);
      out[j + 1] = Math.min(255, g * k);
      out[j + 2] = Math.min(255, b * k);
      out[j + 3] = 255;
    }
}

// ── Film burn: hot blooms that grow in from the edges, added on top (blows out to white) ──
/** Halo and core colours. */
const BURN_HALO = [255, 110, 18];
const BURN_CORE = [255, 236, 190];
/** The three blooms at clip time rel of a clip `dur` long: centre, radius (grow over the clip). */
export function burnBlobs(rel: number, dur: number): { x: number; y: number; r: number }[] {
  const p = Math.max(0, Math.min(1, rel / Math.max(1e-6, dur)));
  const r = 0.18 + 0.55 * p;
  return [
    { x: -0.1 + 0.5 * p, y: 0.3 + 0.1 * Math.sin(rel * 3), r },
    { x: 1.08 - 0.45 * p, y: 0.78 + 0.06 * Math.sin(rel * 2.3 + 1), r: r * 0.85 },
    { x: 0.5 + 0.3 * Math.sin(rel * 1.3), y: -0.12 + 0.45 * p, r: r * 0.7 },
  ];
}
/** Flicker of a burn: a fast uneven shimmer. */
export const burnFlicker = (rel: number) => 0.85 + 0.15 * Math.sin(rel * 37) * Math.sin(rel * 11.3 + 0.7);
/** ffmpeg (geq) expression of one colour channel of the burn layer at LEAK_W×LEAK_H. */
export function burnChannelExpr(ch: 0 | 1 | 2, k: string, tt: string, dur: number): string {
  const p = `clip(${tt}/${dur.toFixed(4)},0,1)`;
  const r = `(0.18+0.55*${p})`;
  const blobs = [
    [`(-0.1+0.5*${p})`, `(0.3+0.1*sin(${tt}*3))`, r],
    [`(1.08-0.45*${p})`, `(0.78+0.06*sin(${tt}*2.3+1))`, `(${r}*0.85)`],
    [`(0.5+0.3*sin(${tt}*1.3))`, `(-0.12+0.45*${p})`, `(${r}*0.7)`],
  ] as const;
  const d2 = (x: string, y: string) => `(pow(X/W-${x},2)+pow((Y/H-${y})*H/W,2))`;
  const terms = blobs.map(([x, y, rr]) => `${BURN_HALO[ch]}*exp(-${d2(x, y)}/(${rr}*${rr}*0.5))+${BURN_CORE[ch]}*exp(-${d2(x, y)}/(${rr}*${rr}*0.1))`);
  return `min(255,(${terms.join('+')})*${k}*(0.85+0.15*sin(${tt}*37)*sin(${tt}*11.3+0.7)))`;
}
/** The same burn frame in JS (RGBA bytes, LEAK_W×LEAK_H) for the preview. */
export function burnFrame(rel: number, dur: number, k: number, out: Uint8ClampedArray) {
  const blobs = burnBlobs(rel, dur);
  const fl = burnFlicker(rel);
  const W = LEAK_W;
  const H = LEAK_H;
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const c = [0, 0, 0];
      for (const bl of blobs) {
        const d2 = (x / W - bl.x) ** 2 + ((y / H - bl.y) * (H / W)) ** 2;
        const halo = Math.exp(-d2 / (bl.r * bl.r * 0.5));
        const core = Math.exp(-d2 / (bl.r * bl.r * 0.1));
        for (let i = 0; i < 3; i++) c[i] += BURN_HALO[i] * halo + BURN_CORE[i] * core;
      }
      const j = (y * W + x) * 4;
      for (let i = 0; i < 3; i++) out[j + i] = Math.min(255, c[i] * k * fl);
      out[j + 3] = 255;
    }
}
