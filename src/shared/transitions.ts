/**
 * Transitions between clips on the same picture lane (CapCut-style), stored on the incoming clip (`transIn`).
 * The transition is centred on the cut: it runs from cut − d/2 to cut + d/2.
 *  - Overlap types (dissolve, slide, push, wipe, zoom): the outgoing clip keeps playing d/2 past its out point
 *    and the incoming one starts d/2 before its in point (frames are held if the source runs out).
 *  - Dip types: hard cut underneath a colour that fades in and out.
 * The preview and the export both use `layerWindow` + `transLook` so they show the same thing.
 */
import { clipEnd, type Clip, type Edl } from './edl';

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
  type: TransType;
  duration: number;
}

export const isDip = (t: TransType) => t === 'dip-black' || t === 'dip-white';
export const dipColor = (t: TransType) => (t === 'dip-white' ? '#ffffff' : '#000000');
const PICTURE = new Set(['V1', 'V2']);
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
  return { type: c.transIn.type as TransType, duration: d };
}

/** How far a clip's picture extends past its own edges because of transitions, and its transitions. */
export function layerWindow(e: Edl, c: Clip) {
  const tin = transOf(e, c);
  const nxt = nextOnLane(e, c);
  const tout = nxt ? transOf(e, nxt) : null;
  const pre = tin && !isDip(tin.type) && prevOnLane(e, c) ? tin.duration / 2 : 0;
  const post = tout && !isDip(tout.type) ? tout.duration / 2 : 0;
  return { pre, post, tin, tout, from: c.start - pre, to: clipEnd(c) + post };
}

/** 0..1 progress of a transition centred on `cut` at time t. */
export const transP = (cut: number, d: number, t: number) => Math.max(0, Math.min(1, (t - (cut - d / 2)) / d));
const smooth = (p: number) => p * p * (3 - 2 * p);

/** What a layer looks like at progress p: as the incoming ('in') or outgoing ('out') side. */
export function transLook(type: TransType, p: number, side: 'in' | 'out') {
  const e = smooth(p);
  const r = { alpha: 1, dx: 0, dy: 0, scale: 1, wipe: null as null | { keepFrom: 'left' | 'right'; frac: number } };
  if (side === 'in') {
    if (type === 'dissolve') r.alpha = p;
    else if (type === 'zoom-in') {
      r.alpha = Math.min(1, p * 1.6);
      r.scale = 1.25 - 0.25 * e;
    } else if (type === 'slide-left' || type === 'push-left') r.dx = 1 - e;
    else if (type === 'slide-right' || type === 'push-right') r.dx = -(1 - e);
    else if (type === 'slide-up') r.dy = 1 - e;
    else if (type === 'slide-down') r.dy = -(1 - e);
    else if (type === 'wipe-left') r.wipe = { keepFrom: 'right', frac: p }; // revealed from the right edge
    else if (type === 'wipe-right') r.wipe = { keepFrom: 'left', frac: p };
  } else {
    if (type === 'push-left') r.dx = -e;
    else if (type === 'push-right') r.dx = e;
  }
  return r;
}

/** Dip colour opacity at time t for a dip transition on the cut. */
export const dipAlpha = (p: number) => 1 - Math.abs(2 * p - 1);

/** Picture layers of a lane visible at t (with their transition looks), in drawing order, plus any dip overlays. */
export function laneLayersAt(e: Edl, lane: 'V1' | 'V2', t: number) {
  const clips = e.clips.filter((c) => c.lane === lane).sort((a, b) => a.start - b.start);
  // Alternate media slots across overlap transitions so both sides can play the same file at once.
  const slots = new Map<string, number>();
  let slot = 0;
  for (const c of clips) {
    const tin = transOf(e, c);
    if (tin && !isDip(tin.type) && prevOnLane(e, c)) slot = 1 - slot;
    slots.set(c.id, slot);
  }
  const layers: { c: Clip; slot: number; look: ReturnType<typeof transLook> | null; lookOut: ReturnType<typeof transLook> | null }[] = [];
  const dips: { color: string; alpha: number }[] = [];
  for (const c of clips) {
    const w = layerWindow(e, c);
    if (w.tin && isDip(w.tin.type)) {
      const p = transP(c.start, w.tin.duration, t);
      if (p > 0 && p < 1) dips.push({ color: dipColor(w.tin.type), alpha: dipAlpha(p) });
    }
    if (t < w.from || t >= w.to) continue;
    const look = w.tin && w.pre ? transLook(w.tin.type, transP(c.start, w.tin.duration, t), 'in') : null;
    const lookOut = w.tout && w.post ? transLook(w.tout.type, transP(clipEnd(c), w.tout.duration, t), 'out') : null;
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
  if (c.transIn) t = { type: c.transIn.type as TransType, duration: c.transIn.duration };
  else if (c.linkId) {
    const v = e.clips.find((x) => x.linkId === c.linkId && PICTURE.has(x.lane));
    if (v) t = transOf(e, v);
  }
  if (!t) return null;
  const prev = prevOnLane(e, c);
  if (!prev && !isDip(t.type)) return null;
  const lim = Math.min(c.duration, prev ? prev.duration : c.duration);
  return { type: isDip(t.type) ? t.type : 'dissolve', duration: Math.max(0.05, Math.min(t.duration, lim)) };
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
