/**
 * Transitions between clips on the same picture lane (CapCut-style), stored on the incoming clip (`transIn`).
 * The transition is centred on the cut: it runs from cut − d/2 to cut + d/2.
 *  - Overlap types (dissolve, slide, push, wipe, zoom): the outgoing clip keeps playing d/2 past its out point
 *    and the incoming one starts d/2 before its in point (frames are held if the source runs out).
 *  - Dip types: hard cut underneath a colour that fades in and out.
 * The preview and the export both use `layerWindow` + `transLook` so they show the same thing.
 */
import { clipEnd, type Clip, type Edl } from './edl';
import type { Curve, TransDef, TransSide } from './fx';

export const TRANSITIONS = [
  { id: 'dissolve', label: 'Dissolve' },
  { id: 'dip-black', label: 'Dip to black' },
  { id: 'dip-white', label: 'Dip to white' },
  { id: 'slide-left', label: 'Slide in ←' },
  { id: 'slide-right', label: 'Slide in →' },
  { id: 'slide-up', label: 'Slide in ↑' },
  { id: 'slide-down', label: 'Slide in ↓' },
  { id: 'push-left', label: 'Push ←' },
  { id: 'push-right', label: 'Push →' },
  { id: 'wipe-left', label: 'Wipe ←' },
  { id: 'wipe-right', label: 'Wipe →' },
  { id: 'zoom-in', label: 'Zoom in' },
] as const;
export type TransType = (typeof TRANSITIONS)[number]['id'];
export const TRANS_IDS = TRANSITIONS.map((t) => t.id) as [TransType, ...TransType[]];
export interface Trans {
  type: TransType | 'custom';
  duration: number;
  def?: TransDef; // type 'custom'
}

export const isDip = (t: string) => t === 'dip-black' || t === 'dip-white';
export const dipColor = (t: string) => (t === 'dip-white' ? '#ffffff' : '#000000');
/** Hard cut underneath (dips, and custom transitions without overlap): neither clip extends past the cut. */
export const noOverlap = (t: Trans) => isDip(t.type) || (t.type === 'custom' && t.def?.overlap === false);
/** A custom transition's definition (unknown types play as a dissolve). */
export const customDef = (t: Pick<Trans, 'type' | 'def'> | null | undefined): TransDef | null => (t?.type === 'custom' && t.def ? t.def : null);

// ── Curves ───────────────────────────────────────────────────────────────────
export function easeP(p: number, ease: TransDef['ease'] = 'smooth') {
  const q = Math.max(0, Math.min(1, p));
  return ease === 'linear' ? q : ease === 'in' ? q * q : ease === 'out' ? 1 - (1 - q) * (1 - q) : q * q * (3 - 2 * q);
}
/** Value of a curve at progress p (0..1). */
export function curveAt(k: Curve, p: number): number {
  const keys = [...k].sort((a, b) => a[0] - b[0]);
  if (p <= keys[0][0]) return keys[0][1];
  for (let i = 1; i < keys.length; i++) {
    const [p1, v1] = keys[i];
    if (p <= p1) {
      const [p0, v0] = keys[i - 1];
      return p1 > p0 ? v0 + ((v1 - v0) * (p - p0)) / (p1 - p0) : v1;
    }
  }
  return keys[keys.length - 1][1];
}
/** The same as an ffmpeg expression of a progress expression `pe` (already eased). */
export function curveExpr(k: Curve, pe: string): string {
  const keys = [...k].sort((a, b) => a[0] - b[0]);
  const n = (v: number) => (v < 0 ? `(${v.toFixed(4)})` : v.toFixed(4));
  let expr = n(keys[keys.length - 1][1]);
  for (let i = keys.length - 1; i >= 1; i--) {
    const [p0, v0] = keys[i - 1];
    const [p1, v1] = keys[i];
    const seg = p1 > p0 ? `${n(v0)}+${n(v1 - v0)}*(${pe}-${p0.toFixed(4)})/${(p1 - p0).toFixed(4)}` : n(v1);
    expr = `if(lte(${pe},${p1.toFixed(4)}),${seg},${expr})`;
  }
  return `if(lte(${pe},${keys[0][0].toFixed(4)}),${n(keys[0][1])},${expr})`;
}
/** ffmpeg expression of the eased progress for a raw progress expression. */
export function easeExpr(raw: string, ease: TransDef['ease'] = 'smooth') {
  const q = `clip(${raw},0,1)`;
  return ease === 'linear' ? q : ease === 'in' ? `(${q}*${q})` : ease === 'out' ? `(1-(1-${q})*(1-${q}))` : `(${q}*${q}*(3-2*${q}))`;
}

/** Ready-made custom transitions (also examples for the AI). */
export const TRANS_STYLES: { id: string; def: TransDef }[] = [
  {
    id: 'whip-left',
    def: {
      name: 'Whip pan ←',
      ease: 'smooth',
      overlap: true,
      out: { x: [[0, 0], [1, -1]], blur: [[0, 0], [0.35, 1], [1, 1]] },
      in: { x: [[0, 1], [1, 0]], blur: [[0, 1], [0.65, 1], [1, 0]] },
    },
  },
  {
    id: 'spin',
    def: {
      name: 'Spin in',
      ease: 'out',
      overlap: true,
      out: { scale: [[0, 1], [1, 1.3]], alpha: [[0.4, 1], [1, 0]] },
      in: { rotation: [[0, -180], [1, 0]], scale: [[0, 0.2], [1, 1]], alpha: [[0, 0], [0.35, 1]] },
    },
  },
  {
    id: 'zoom-punch',
    def: {
      name: 'Zoom punch',
      ease: 'smooth',
      overlap: true,
      out: { scale: [[0, 1], [1, 1.8]], blur: [[0.3, 0], [1, 0.9]], alpha: [[0.45, 1], [0.55, 0]] },
      in: { scale: [[0, 1.8], [1, 1]], blur: [[0, 0.9], [0.7, 0]], alpha: [[0.45, 0], [0.55, 1]] },
      flash: { color: '#ffffff', keys: [[0.4, 0], [0.5, 0.7], [0.65, 0]] },
    },
  },
  {
    id: 'camera-flash',
    def: {
      name: 'Camera flash',
      ease: 'linear',
      overlap: false,
      out: {},
      in: { scale: [[0.5, 1.08], [1, 1]] },
      flash: { color: '#ffffff', keys: [[0, 0], [0.48, 1], [0.6, 0.85], [1, 0]] },
    },
  },
  {
    id: 'drop-in',
    def: {
      name: 'Drop in (bounce)',
      ease: 'linear',
      overlap: true,
      out: { y: [[0, 0], [1, 0.15]], alpha: [[0.6, 1], [1, 0.6]] },
      in: { y: [[0, -1], [0.6, 0], [0.75, -0.05], [0.9, 0], [0.96, -0.012], [1, 0]] },
    },
  },
  {
    id: 'swing',
    def: { name: 'Swing in', ease: 'out', overlap: true, out: {}, in: { x: [[0, 1], [1, 0]], rotation: [[0, 30], [1, 0]] } },
  },
  {
    id: 'blur-dissolve',
    def: { name: 'Blur dissolve', ease: 'smooth', overlap: true, out: { blur: [[0, 0], [1, 1]] }, in: { alpha: [[0, 0], [1, 1]], blur: [[0, 1], [1, 0]] } },
  },
  {
    id: 'glitch',
    def: {
      name: 'Glitch cut',
      ease: 'linear',
      overlap: false,
      out: { glitch: [[0, 0], [0.3, 0.5], [0.5, 1]], rgb: [[0, 0], [0.5, 1]], x: [[0.35, 0], [0.4, 0.03], [0.45, -0.03], [0.5, 0]] },
      in: { glitch: [[0.5, 1], [0.75, 0.4], [1, 0]], rgb: [[0.5, 1], [1, 0]], x: [[0.5, -0.03], [0.55, 0.03], [0.6, 0]] },
    },
  },
  {
    id: 'rgb-split',
    def: {
      name: 'RGB split zoom',
      ease: 'smooth',
      overlap: true,
      out: { rgb: [[0, 0], [1, 1]], scale: [[0, 1], [1, 1.15]], alpha: [[0.4, 1], [0.6, 0]] },
      in: { rgb: [[0, 1], [1, 0]], scale: [[0, 0.88], [1, 1]], alpha: [[0.4, 0], [0.6, 1]] },
    },
  },
  {
    id: 'iris-open',
    def: { name: 'Iris open', ease: 'smooth', overlap: true, out: {}, in: { iris: [[0, 0], [1, 1]] } },
  },
  {
    id: 'iris-zoom',
    def: { name: 'Iris punch', ease: 'out', overlap: true, out: { scale: [[0, 1], [1, 1.2]] }, in: { iris: [[0, 0], [0.7, 1]], scale: [[0, 1.3], [1, 1]] }, flash: { color: '#ffffff', keys: [[0, 0], [0.15, 0.5], [0.45, 0]] } },
  },
  {
    id: 'push-up',
    def: { name: 'Push up', ease: 'smooth', overlap: true, out: { y: [[0, 0], [1, -1]] }, in: { y: [[0, 1], [1, 0]] } },
  },
  {
    id: 'whip-up',
    def: { name: 'Whip pan ↑', ease: 'smooth', overlap: true, out: { y: [[0, 0], [1, -1]], blur: [[0, 0], [0.35, 1], [1, 1]] }, in: { y: [[0, 1], [1, 0]], blur: [[0, 1], [0.65, 1], [1, 0]] } },
  },
  {
    id: 'zoom-out',
    def: { name: 'Zoom out', ease: 'smooth', overlap: true, out: { scale: [[0, 1], [1, 0.5]], alpha: [[0.5, 1], [1, 0]] }, in: { scale: [[0, 1.5], [1, 1]], alpha: [[0, 0], [0.5, 1]] } },
  },
  {
    id: 'spin-out',
    // the incoming clip is drawn on top, so it waits (invisible) while the outgoing one spins away over black
    def: { name: 'Spin out', ease: 'linear', overlap: true, out: { rotation: [[0, 0], [0.6, 200]], scale: [[0, 1], [0.6, 0.05]], alpha: [[0.5, 1], [0.6, 0]] }, in: { alpha: [[0, 0], [0.55, 0], [1, 1]], scale: [[0.55, 1.12], [1, 1]] } },
  },
  {
    id: 'shake-cut',
    def: {
      name: 'Impact shake',
      ease: 'linear',
      overlap: false,
      out: { scale: [[0, 1], [0.5, 1.08]] },
      in: { x: [[0.5, 0.04], [0.56, -0.035], [0.62, 0.025], [0.7, -0.015], [0.8, 0.006], [0.9, 0]], y: [[0.5, -0.03], [0.58, 0.025], [0.66, -0.015], [0.76, 0.008], [0.9, 0]], scale: [[0.5, 1.1], [1, 1]], blur: [[0.5, 0.5], [0.7, 0]] },
      flash: { color: '#ffffff', keys: [[0.45, 0], [0.5, 0.8], [0.6, 0]] },
    },
  },
  {
    id: 'flash-black',
    def: { name: 'Blackout punch', ease: 'linear', overlap: false, out: { scale: [[0, 1], [0.5, 1.12]] }, in: { scale: [[0.5, 1.12], [1, 1]] }, flash: { color: '#000000', keys: [[0.3, 0], [0.5, 1], [0.7, 0]] } },
  },
  {
    id: 'glitch-slide',
    def: { name: 'Glitch slide', ease: 'smooth', overlap: true, out: { x: [[0, 0], [1, -0.4]], glitch: [[0, 0], [1, 0.8]], alpha: [[0.5, 1], [0.8, 0]] }, in: { x: [[0, 0.4], [1, 0]], glitch: [[0, 0.8], [1, 0]], rgb: [[0, 0.8], [1, 0]] } },
  },
  {
    id: 'vhs-rewind',
    def: {
      name: 'VHS rewind',
      ease: 'linear',
      overlap: false,
      out: { y: [[0, 0], [0.2, 0.02], [0.3, -0.03], [0.4, 0.05], [0.5, -0.08]], glitch: [[0, 0.2], [0.5, 1]], rgb: [[0, 0.3], [0.5, 1]], blur: [[0.3, 0], [0.5, 0.4]] },
      in: { y: [[0.5, 0.08], [0.6, -0.05], [0.7, 0.02], [0.85, 0]], glitch: [[0.5, 1], [0.9, 0]], rgb: [[0.5, 1], [1, 0]], blur: [[0.5, 0.4], [0.7, 0]] },
    },
  },
  {
    id: 'drop-out',
    def: { name: 'Fall away', ease: 'linear', overlap: true, out: { y: [[0, 0], [0.15, -0.03], [0.65, 1.2]], rotation: [[0, 0], [0.65, 25]] }, in: { alpha: [[0, 0], [0.5, 0], [0.9, 1]], scale: [[0.5, 0.9], [1, 1]] } },
  },
  {
    id: 'twist',
    def: { name: 'Twist zoom', ease: 'smooth', overlap: true, out: { rotation: [[0, 0], [1, 90]], scale: [[0, 1], [1, 2.5]], alpha: [[0.4, 1], [0.6, 0]], blur: [[0.3, 0], [1, 0.8]] }, in: { rotation: [[0, -90], [1, 0]], scale: [[0, 0.4], [1, 1]], alpha: [[0.4, 0], [0.6, 1]], blur: [[0, 0.8], [0.7, 0]] } },
  },
  {
    id: 'wipe-down',
    def: { name: 'Wipe down', ease: 'smooth', overlap: true, out: {}, in: { wipe: { dir: 'down', keys: [[0, 0], [1, 1]] } } },
  },
];
const PICTURE = new Set(['V1', 'V2', 'O1', 'O2', 'O3']);
const EPS = 0.05;

/** The clip that ends where `c` starts, on the same lane (the outgoing side of c's transition). */
export function prevOnLane(e: Edl, c: Clip): Clip | null {
  return e.clips.find((x) => x.id !== c.id && x.lane === c.lane && Math.abs(clipEnd(x) - c.start) < EPS) ?? null;
}
export function nextOnLane(e: Edl, c: Clip): Clip | null {
  return e.clips.find((x) => x.id !== c.id && x.lane === c.lane && Math.abs(x.start - clipEnd(c)) < EPS) ?? null;
}

/** A transition never takes more than half of either clip. */
export function transOf(e: Edl, c: Clip): Trans | null {
  if (!c.transIn || !PICTURE.has(c.lane)) return null;
  const prev = prevOnLane(e, c);
  const lim = Math.min(c.duration, prev ? prev.duration : c.duration);
  const d = Math.max(0.1, Math.min(c.transIn.duration, lim));
  if (c.transIn.type === 'custom') return c.transIn.def ? { type: 'custom', duration: d, def: c.transIn.def } : { type: 'dissolve', duration: d };
  return { type: c.transIn.type as TransType, duration: d };
}

/** How far a clip's picture extends past its own edges because of transitions, and its transitions. */
export function layerWindow(e: Edl, c: Clip) {
  const tin = transOf(e, c);
  const nxt = nextOnLane(e, c);
  const tout = nxt ? transOf(e, nxt) : null;
  const pre = tin && !noOverlap(tin) && prevOnLane(e, c) ? tin.duration / 2 : 0;
  const post = tout && !noOverlap(tout) ? tout.duration / 2 : 0;
  return { pre, post, tin, tout, from: c.start - pre, to: clipEnd(c) + post };
}

/** 0..1 progress of a transition centred on `cut` at time t. */
export const transP = (cut: number, d: number, t: number) => Math.max(0, Math.min(1, (t - (cut - d / 2)) / d));
const smooth = (p: number) => p * p * (3 - 2 * p);

export interface Look {
  alpha: number;
  dx: number;
  dy: number;
  scale: number;
  rotation: number; // degrees
  blur: number; // 0..1
  rgb: number; // RGB split 0..1
  glitch: number; // strip glitch 0..1
  tick: number; // which random glitch pattern (changes GLITCH_HZ times a second)
  iris: number | null; // circle reveal radius (1 = all of it)
  wipe: null | { dir: 'left' | 'right' | 'up' | 'down'; frac: number }; // frac of the picture shown
}

// ── Glitch / RGB split (same maths in the preview shader and the export's geq) ──
export const GLITCH_BANDS = 18;
export const GLITCH_MAX = 0.08; // strip shift at glitch 1, fraction of the width
export const RGB_MAX = 0.025; // channel offset at rgb 1, fraction of the width
export const GLITCH_HZ = 20;
const fract = (x: number) => x - Math.floor(x);
/** Deterministic noise 0..1 (the classic shader hash; ffmpeg evaluates the same formula). */
export const hash = (n: number) => fract(Math.sin(n) * 43758.5453);
/** Sideways shift of strip `band` (fraction of the width) for glitch amount a and pattern `tick`. */
export function glitchShift(a: number, tick: number, band: number): number {
  if (a <= 0) return 0;
  if (hash(band * 12.9898 + tick * 78.233) >= 0.15 + 0.6 * a) return 0;
  return (hash(band * 39.346 + tick * 11.135 + 7.13) * 2 - 1) * a * GLITCH_MAX;
}
/** ffmpeg expression of glitchShift in pixels; A = amount expr, K = tick expr, B = strip index expr, W = width expr. */
export function glitchShiftExpr(A: string, K: string, W: string, B: string): string {
  const h = (x: string) => `(sin(${x})*43758.5453-floor(sin(${x})*43758.5453))`;
  return `lt(${h(`${B}*12.9898+${K}*78.233`)},0.15+0.6*${A})*(${h(`${B}*39.346+${K}*11.135+7.13`)}*2-1)*${A}*${GLITCH_MAX}*${W}`;
}

/** Blur radius for blur 1, as a fraction of the frame width (same in the preview and the export). */
export const TRANS_BLUR = 0.02;

/** One side of a custom transition at progress p. */
export function sideLook(def: TransDef, s: TransSide, p: number, dur = 1): Look {
  const q = easeP(p, def.ease);
  const at = (k: Curve | undefined, d: number) => (k ? curveAt(k, q) : d);
  return {
    alpha: Math.max(0, Math.min(1, at(s.alpha, 1))),
    dx: at(s.x, 0),
    dy: at(s.y, 0),
    scale: Math.max(0.01, at(s.scale, 1)),
    rotation: at(s.rotation, 0),
    blur: Math.max(0, Math.min(1, at(s.blur, 0))),
    rgb: Math.max(0, Math.min(1, at(s.rgb, 0))),
    glitch: Math.max(0, Math.min(1, at(s.glitch, 0))),
    tick: Math.floor(Math.max(0, p) * dur * GLITCH_HZ + 1e-6),
    iris: s.iris ? Math.max(0, curveAt(s.iris, q)) : null,
    wipe: s.wipe ? { dir: s.wipe.dir, frac: Math.max(0, Math.min(1, curveAt(s.wipe.keys, q))) } : null,
  };
}

/** What a layer looks like at progress p: as the incoming ('in') or outgoing ('out') side. */
export function transLook(type: string, p: number, side: 'in' | 'out', def?: TransDef | null, dur = 1): Look {
  if (type === 'custom' && def) return sideLook(def, side === 'in' ? def.in : def.out, p, dur);
  const e = smooth(p);
  const r: Look = { alpha: 1, dx: 0, dy: 0, scale: 1, rotation: 0, blur: 0, rgb: 0, glitch: 0, tick: 0, iris: null, wipe: null };
  if (side === 'in') {
    if (type === 'dissolve') r.alpha = p;
    else if (type === 'zoom-in') {
      r.alpha = Math.min(1, p * 1.6);
      r.scale = 1.25 - 0.25 * e;
    } else if (type === 'slide-left' || type === 'push-left') r.dx = 1 - e;
    else if (type === 'slide-right' || type === 'push-right') r.dx = -(1 - e);
    else if (type === 'slide-up') r.dy = 1 - e;
    else if (type === 'slide-down') r.dy = -(1 - e);
    else if (type === 'wipe-left') r.wipe = { dir: 'left', frac: p }; // revealed from the right edge
    else if (type === 'wipe-right') r.wipe = { dir: 'right', frac: p };
  } else {
    if (type === 'push-left') r.dx = -e;
    else if (type === 'push-right') r.dx = e;
  }
  return r;
}

/** Dip colour opacity at time t for a dip transition on the cut. */
export const dipAlpha = (p: number) => 1 - Math.abs(2 * p - 1);

/** Picture layers of a lane visible at t (with their transition looks), in drawing order, plus any dip overlays. */
export function laneLayersAt(e: Edl, lane: string, t: number) {
  const clips = e.clips.filter((c) => c.lane === lane).sort((a, b) => a.start - b.start);
  // Alternate media slots across overlap transitions so both sides can play the same file at once.
  const slots = new Map<string, number>();
  let slot = 0;
  for (const c of clips) {
    const tin = transOf(e, c);
    if (tin && !noOverlap(tin) && prevOnLane(e, c)) slot = 1 - slot;
    slots.set(c.id, slot);
  }
  const layers: { c: Clip; slot: number; look: Look | null; lookOut: Look | null }[] = [];
  const dips: { color: string; alpha: number }[] = [];
  for (const c of clips) {
    const w = layerWindow(e, c);
    if (w.tin && isDip(w.tin.type)) {
      const p = transP(c.start, w.tin.duration, t);
      if (p > 0 && p < 1) dips.push({ color: dipColor(w.tin.type), alpha: dipAlpha(p) });
    }
    const fl = customDef(w.tin)?.flash;
    if (w.tin && fl) {
      const p = transP(c.start, w.tin.duration, t);
      const a = Math.max(0, Math.min(1, curveAt(fl.keys, easeP(p, w.tin.def!.ease))));
      if (p > 0 && p < 1 && a > 0.001) dips.push({ color: fl.color, alpha: a });
    }
    if (t < w.from || t >= w.to) continue;
    // custom transitions shape both sides even without overlap (e.g. a zoom settling after a flash cut)
    const inP = w.tin && (w.pre || customDef(w.tin)) ? transP(c.start, w.tin.duration, t) : null;
    const outP = w.tout && (w.post || customDef(w.tout)) ? transP(clipEnd(c), w.tout.duration, t) : null;
    const look = w.tin && inP != null && inP < 1 ? transLook(w.tin.type, inP, 'in', w.tin.def, w.tin.duration) : null;
    const lookOut = w.tout && outP != null && outP > 0 ? transLook(w.tout.type, outP, 'out', w.tout.def, w.tout.duration) : null;
    layers.push({ c, slot: slots.get(c.id) ?? 0, look, lookOut });
  }
  // Coming up within a second: lets the preview get those videos ready (seeked) before they are needed.
  const upcoming = clips
    .map((c) => ({ c, slot: slots.get(c.id) ?? 0, from: layerWindow(e, c).from }))
    .filter((x) => x.from > t && x.from - t < 1);
  return { layers, dips, upcoming };
}

// ── Audio crossfades ─────────────────────────────────────────────────────────
const AUDIO = new Set(['A1', 'A2', 'A3']);

/**
 * Transition into an audio clip: its own crossfade (set on the audio clip), or else the transition of the
 * picture it is linked to. Overlap types become a crossfade; dips fade out to silence and back in.
 */
export function audioTransOf(e: Edl, c: Clip): Trans | null {
  if (!AUDIO.has(c.lane)) return null;
  let t: Trans | null = null;
  if (c.transIn) t = { type: c.transIn.type as TransType, duration: c.transIn.duration, def: c.transIn.def };
  else if (c.linkId) {
    const v = e.clips.find((x) => x.linkId === c.linkId && PICTURE.has(x.lane));
    if (v) t = transOf(e, v);
  }
  if (!t) return null;
  const prev = prevOnLane(e, c);
  if (!prev && !noOverlap(t)) return null;
  const lim = Math.min(c.duration, prev ? prev.duration : c.duration);
  // overlap → crossfade; hard cuts (dips, custom without overlap) → fade out to silence and back in
  return { type: noOverlap(t) ? 'dip-black' : 'dissolve', duration: Math.max(0.05, Math.min(t.duration, lim)) };
}

export function audioWindow(e: Edl, c: Clip) {
  const tin = audioTransOf(e, c);
  const nxt = nextOnLane(e, c);
  const tout = nxt ? audioTransOf(e, nxt) : null;
  const pre = tin && !isDip(tin.type) ? tin.duration / 2 : 0;
  const post = tout && !isDip(tout.type) ? tout.duration / 2 : 0;
  return { pre, post, tin, tout, from: c.start - pre, to: clipEnd(c) + post };
}

/** Crossfade gain (0..1) of an audio clip at timeline time t. */
export function audioGainAt(c: Clip, w: ReturnType<typeof audioWindow>, t: number): number {
  let g = 1;
  if (w.tin) {
    const p = transP(c.start, w.tin.duration, t);
    g *= isDip(w.tin.type) ? Math.max(0, 2 * p - 1) : p;
  }
  if (w.tout) {
    const p = transP(clipEnd(c), w.tout.duration, t);
    g *= isDip(w.tout.type) ? Math.max(0, 1 - 2 * p) : 1 - p;
  }
  return g;
}

/** Audio clips of a lane heard at t, with their crossfade gain and a player slot (two players across a crossfade). */
export function audioLayersAt(e: Edl, lane: 'A1' | 'A2' | 'A3', t: number) {
  const clips = e.clips.filter((c) => c.lane === lane).sort((a, b) => a.start - b.start);
  let slot = 0;
  const out: { c: Clip; slot: number; gain: number }[] = [];
  for (const c of clips) {
    const w = audioWindow(e, c);
    if (w.pre) slot = 1 - slot;
    if (t >= w.from && t < w.to) out.push({ c, slot, gain: audioGainAt(c, w, t) });
  }
  return out;
}
