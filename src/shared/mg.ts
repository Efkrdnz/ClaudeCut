/**
 * Motion graphics: a graphic is data (layers, each with in/out animations, idle loops and keyframes) drawn by
 * ONE function, `drawMg`, on a Canvas 2D context. The preview draws it on its canvas in the browser; the export
 * draws the same frames in Node (@napi-rs/canvas, Skia, like Chrome) and lays them over the video. So the preview
 * and the export can't drift apart.
 *
 * Units: x / y are fractions of the frame (the layer's anchor point); every size (w, h, text size, radius,
 * stroke, distances) is a fraction of the frame HEIGHT, so a graphic looks the same at any resolution and works
 * in 16:9 and 9:16. Times are seconds from the clip's start; `end` counts back from the clip's end.
 * Text and colours can use {{name}} placeholders filled from `params` (the template's settings).
 */
import { z } from 'zod';

const Num = z.number().finite();

export const MG_EASES = ['linear', 'in', 'out', 'inOut', 'back', 'elastic', 'bounce'] as const;
export type MgEase = (typeof MG_EASES)[number];
export const MG_ANIMS = ['none', 'fade', 'pop', 'slide-up', 'slide-down', 'slide-left', 'slide-right', 'scale-x', 'scale-y', 'wipe-right', 'wipe-left', 'typewriter', 'drop', 'spin', 'zoom'] as const;
export type MgAnimType = (typeof MG_ANIMS)[number];
export const MG_ANIM_LABEL: Record<MgAnimType, string> = {
  none: 'None',
  fade: 'Fade',
  pop: 'Pop',
  'slide-up': 'Slide up',
  'slide-down': 'Slide down',
  'slide-left': 'Slide left',
  'slide-right': 'Slide right',
  'scale-x': 'Grow sideways',
  'scale-y': 'Grow up',
  'wipe-right': 'Wipe right',
  'wipe-left': 'Wipe left',
  typewriter: 'Typewriter',
  drop: 'Drop + bounce',
  spin: 'Spin',
  zoom: 'Zoom from big',
};
export const MG_LOOPS = ['none', 'pulse', 'float', 'shake', 'spin', 'blink', 'wiggle'] as const;
export const MG_PROPS = ['x', 'y', 'scale', 'rotation', 'opacity'] as const;
export type MgProp = (typeof MG_PROPS)[number];

const AnimSchema = z.object({
  type: z.enum(MG_ANIMS),
  dur: Num.min(0.05).max(5).default(0.45),
  delay: Num.min(0).max(30).default(0),
  ease: z.enum(MG_EASES).optional(),
  by: z.enum(['whole', 'word', 'letter']).default('whole'), // text: animate words / letters one after another
  stagger: Num.min(0).max(1).default(0.04),
  dist: Num.min(0).max(2).optional(), // how far slides travel (fraction of frame height)
});
export type MgAnim = z.infer<typeof AnimSchema>;

const KeySchema = z.object({ t: Num.min(0), v: Num, e: z.enum(MG_EASES).optional() });
const Colour = z.string().max(40);

export const MgLayerSchema = z.object({
  id: z.string().max(40),
  name: z.string().max(60).optional(),
  type: z.enum(['text', 'rect', 'ellipse', 'poly', 'image']),
  x: Num.min(-2).max(3),
  y: Num.min(-2).max(3),
  ox: Num.min(-5).max(5).optional(), // + this offset in frame heights (stays put in 16:9 and 9:16)
  anchor: z.enum(['left', 'center', 'right']).default('center'), // which side of the layer sits on x
  w: Num.min(0).max(10).default(0.2),
  h: Num.min(0).max(10).default(0.1),
  // text
  text: z.string().max(400).optional(),
  font: z.string().max(60).optional(),
  size: Num.min(0.005).max(2).optional(),
  spacing: Num.min(-0.5).max(2).optional(), // letter spacing, em
  upper: z.boolean().optional(),
  // paint
  fill: Colour.optional(),
  stroke: z.object({ color: Colour, width: Num.min(0).max(0.2) }).optional(),
  radius: Num.min(0).max(2).optional(),
  shadow: z.object({ color: Colour, blur: Num.min(0).max(0.3), x: Num.min(-0.3).max(0.3), y: Num.min(-0.3).max(0.3) }).optional(),
  pts: z.array(z.tuple([Num, Num])).max(64).optional(), // poly: points in the w×h box (0..1), centred on the anchor
  src: z.string().max(500).optional(), // image
  opacity: Num.min(0).max(1).default(1),
  rotation: Num.min(-3600).max(3600).default(0),
  scale: Num.min(0).max(20).default(1),
  // layout (worked out every frame from the real text widths, so settings of any length fit):
  row: z.string().max(40).optional(), // layers with the same row sit side by side (the first one's x / anchor place the row)
  col: z.string().max(40).optional(), // row members with the same col share one slot (stacked text)
  gap: Num.min(0).max(1).optional(), // space before this member (frame heights; default 0.02)
  wrap: z.array(z.string().max(40)).max(20).optional(), // a shape that sizes itself around these layers…
  pad: Num.min(0).max(1).optional(), // …with this much room on each side
  pin: z.string().max(40).optional(), // centred on that layer (horizontally)
  // timing
  start: Num.min(0).max(3600).default(0),
  end: Num.min(0).max(3600).default(0), // seconds before the clip's end it's gone by
  dur: Num.min(0.05).max(3600).optional(), // or: on screen for this long from `start`
  in: AnimSchema.optional(),
  out: AnimSchema.optional(),
  loop: z.object({ type: z.enum(MG_LOOPS), speed: Num.min(0).max(20).default(1), amount: Num.min(0).max(2).default(0.05) }).optional(),
  count: z
    .object({
      from: Num,
      to: Num,
      dur: Num.min(0).max(60).default(1),
      decimals: z.number().int().min(0).max(3).default(0),
      delay: Num.min(0).max(60).default(0),
      param: z.string().max(40).optional(),
      // steps instead: +`by` at each of these TIMELINE times (markers, beats…), with a pop
      at: z.array(Num).max(2000).optional(),
      by: Num.optional(),
      source: z.enum(['markers', 'beats', 'downbeats', 'hits']).optional(),
    })
    .optional(), // text: {n} counts from → to (or → the setting `param`)
  kf: z.record(z.enum(MG_PROPS), z.array(KeySchema).max(200)).optional(),
});
export type MgLayer = z.infer<typeof MgLayerSchema>;

export const MG_BEAT_EVENTS = ['beat', 'downbeat', 'hit', 'drop'] as const;
export const MG_BEAT_TYPES = ['pulse', 'jump', 'shake', 'tilt'] as const;
/**
 * Links to the rest of the timeline. Times are TIMELINE seconds (so they stay on the music / footage when the
 * clip is moved); `mgLocal` turns them into clip time for drawing.
 */
export const MgLinkSchema = z.object({
  // reacts to the music: a kick on each beat / bar / hit / drop
  beat: z.object({ event: z.enum(MG_BEAT_EVENTS), type: z.enum(MG_BEAT_TYPES), amount: Num.min(0).max(1).default(0.12), times: z.array(Num).max(4000), bpm: Num.nullable().optional() }).optional(),
  // follows something in the footage: its centre (frame fractions) and size (relative) over time
  follow: z.object({ keys: z.array(z.object({ t: Num, x: Num, y: Num, s: Num.optional() })).max(20000), scale: z.boolean().default(false), what: z.string().max(80).optional(), ref: Num.optional() }).optional(),
});
export type MgLink = z.infer<typeof MgLinkSchema>;

export const MgSchema = z.object({
  name: z.string().max(80).optional(),
  template: z.string().max(60).optional(),
  params: z.record(z.string().max(40), z.string().max(200)).optional(),
  layers: z.array(MgLayerSchema).max(40),
  link: MgLinkSchema.optional(),
});
export type Mg = z.infer<typeof MgSchema>;

// ── easing ───────────────────────────────────────────────────────────────────
const cl = (v: number) => Math.max(0, Math.min(1, v));
export function ease(e: MgEase, p0: number): number {
  const p = cl(p0);
  switch (e) {
    case 'linear':
      return p;
    case 'in':
      return p * p * p;
    case 'out':
      return 1 - (1 - p) ** 3;
    case 'inOut':
      return p < 0.5 ? 4 * p * p * p : 1 - (-2 * p + 2) ** 3 / 2;
    case 'back': {
      const c1 = 1.70158;
      const c3 = c1 + 1;
      return 1 + c3 * (p - 1) ** 3 + c1 * (p - 1) ** 2;
    }
    case 'elastic':
      return p === 0 || p === 1 ? p : 2 ** (-10 * p) * Math.sin((p * 10 - 0.75) * ((2 * Math.PI) / 3)) + 1;
    case 'bounce': {
      const n = 7.5625;
      const d = 2.75;
      if (p < 1 / d) return n * p * p;
      if (p < 2 / d) return n * (p - 1.5 / d) ** 2 + 0.75;
      if (p < 2.5 / d) return n * (p - 2.25 / d) ** 2 + 0.9375;
      return n * (p - 2.625 / d) ** 2 + 0.984375;
    }
  }
}
const DEFAULT_EASE: Record<MgAnimType, MgEase> = {
  none: 'linear',
  fade: 'linear',
  pop: 'back',
  'slide-up': 'out',
  'slide-down': 'out',
  'slide-left': 'out',
  'slide-right': 'out',
  'scale-x': 'out',
  'scale-y': 'out',
  'wipe-right': 'inOut',
  'wipe-left': 'inOut',
  typewriter: 'linear',
  drop: 'bounce',
  spin: 'back',
  zoom: 'out',
};

/** How an animation leaves a unit at progress p (0 = not in yet / gone, 1 = in place). dir −1 = leaving. */
export interface AnimState {
  dx: number;
  dy: number;
  sx: number;
  sy: number;
  rot: number;
  alpha: number;
  wipe: number; // visible fraction (wipes), 1 = all
  wipeDir: 1 | -1;
  chars: number; // typewriter: visible fraction of the characters
}
const IDLE: AnimState = { dx: 0, dy: 0, sx: 1, sy: 1, rot: 0, alpha: 1, wipe: 1, wipeDir: 1, chars: 1 };
export function animState(a: MgAnim, raw: number, dir: 1 | -1): AnimState {
  if (a.type === 'none') return IDLE;
  const p = ease(a.ease ?? DEFAULT_EASE[a.type], raw);
  const lin = cl(raw);
  const d = a.dist ?? 0.12;
  const s = { ...IDLE };
  switch (a.type) {
    case 'fade':
      s.alpha = p;
      break;
    case 'pop':
      s.sx = s.sy = Math.max(0, p);
      s.alpha = cl(lin * 4);
      break;
    // slides: in = arrive moving that way; out = keep moving that way to leave
    case 'slide-up':
      s.dy = dir * (1 - p) * d;
      s.alpha = cl(lin * 2.5);
      break;
    case 'slide-down':
      s.dy = -dir * (1 - p) * d;
      s.alpha = cl(lin * 2.5);
      break;
    case 'slide-left':
      s.dx = dir * (1 - p) * d;
      s.alpha = cl(lin * 2.5);
      break;
    case 'slide-right':
      s.dx = -dir * (1 - p) * d;
      s.alpha = cl(lin * 2.5);
      break;
    case 'scale-x':
      s.sx = Math.max(0, p);
      break;
    case 'scale-y':
      s.sy = Math.max(0, p);
      break;
    case 'wipe-right':
      s.wipe = cl(p);
      s.wipeDir = dir === 1 ? 1 : -1;
      break;
    case 'wipe-left':
      s.wipe = cl(p);
      s.wipeDir = dir === 1 ? -1 : 1;
      break;
    case 'typewriter':
      s.chars = lin;
      break;
    case 'drop':
      s.dy = -(1 - p) * d * 1.5 * dir;
      s.alpha = cl(lin * 4);
      break;
    case 'spin':
      s.sx = s.sy = Math.max(0, p);
      s.rot = (1 - p) * -200 * dir;
      s.alpha = cl(lin * 3);
      break;
    case 'zoom':
      s.sx = s.sy = 1 + (1 - p) * 2.5;
      s.alpha = p;
      break;
  }
  return s;
}
const combine = (a: AnimState, b: AnimState): AnimState => ({
  dx: a.dx + b.dx,
  dy: a.dy + b.dy,
  sx: a.sx * b.sx,
  sy: a.sy * b.sy,
  rot: a.rot + b.rot,
  alpha: a.alpha * b.alpha,
  wipe: Math.min(a.wipe, b.wipe),
  wipeDir: a.wipe < 1 ? a.wipeDir : b.wipeDir,
  chars: Math.min(a.chars, b.chars),
});

// ── keyframes ────────────────────────────────────────────────────────────────
export function kfValue(keys: { t: number; v: number; e?: MgEase }[], t: number): number {
  if (t <= keys[0].t) return keys[0].v;
  for (let i = 1; i < keys.length; i++) {
    const b = keys[i];
    if (t <= b.t) {
      const a = keys[i - 1];
      return a.v + (b.v - a.v) * ease(b.e ?? 'inOut', (t - a.t) / (b.t - a.t || 1));
    }
  }
  return keys[keys.length - 1].v;
}
/** The layer's own x, y, scale, rotation, opacity at clip time t (keyframes override the static values). */
export function layerProps(l: MgLayer, t: number): Record<MgProp, number> {
  const out = { x: l.x, y: l.y, scale: l.scale, rotation: l.rotation, opacity: l.opacity };
  for (const p of MG_PROPS) {
    const k = l.kf?.[p];
    if (k?.length) out[p] = kfValue(k, t);
  }
  return out;
}

// ── params ───────────────────────────────────────────────────────────────────
export const fillParams = (s: string | undefined, params: Record<string, string> | undefined) => (s ?? '').replace(/\{\{(\w+)\}\}/g, (_, k) => params?.[k] ?? '');
/** The settings a graphic offers: every {{name}} its layers use, with its current value. */
export function mgParams(mg: Mg): { key: string; value: string; color: boolean }[] {
  const seen = new Map<string, boolean>();
  for (const l of mg.layers)
    for (const [f, v] of [
      ['text', l.text],
      ['fill', l.fill],
      ['stroke', l.stroke?.color],
      ['src', l.src],
    ] as const)
      for (const m of (v ?? '').matchAll(/\{\{(\w+)\}\}/g)) if (!seen.has(m[1])) seen.set(m[1], f === 'fill' || f === 'stroke');
  return [...seen].map(([key, color]) => ({ key, value: mg.params?.[key] ?? '', color }));
}

// ── timing ───────────────────────────────────────────────────────────────────
/** A unit's in and out progress (raw 0..1) at clip time t: unit i of n (letters / words), staggered. */
function unitProgress(l: MgLayer, t: number, D: number, i: number, n: number): { pin: number; pout: number } {
  const s = l.start;
  const e = layerEnd(l, D);
  const a = l.in;
  const b = l.out;
  const si = a && a.by !== 'whole' ? i * a.stagger : 0;
  const pin = a && a.type !== 'none' ? (t - s - a.delay - si) / a.dur : 1;
  // units leave one after another; the last one is gone right at the end
  const so = b && b.by !== 'whole' ? i * b.stagger : 0;
  const total = b && b.by !== 'whole' ? (n - 1) * b.stagger : 0;
  const pout = b && b.type !== 'none' ? (t - (e - b.dur - total) - so) / b.dur : 0;
  return { pin: cl(pin), pout: cl(pout) };
}
/** When the layer leaves (clip time). */
export const layerEnd = (l: MgLayer, D: number) => Math.min(D, l.dur != null ? l.start + l.dur : D - l.end);
/** Is the layer on screen at clip time t? */
export const layerOn = (l: MgLayer, t: number, D: number) => t >= l.start - 1e-6 && t <= layerEnd(l, D) + 1e-6;
/** How long the graphic's intro takes (for thumbnails and "fully in" previews). */
export function mgSettled(mg: Mg): number {
  let m = 0;
  for (const l of mg.layers) {
    const units = l.type === 'text' ? fillParams(l.text, mg.params).length : 1;
    const a = l.in;
    const st = a && a.by !== 'whole' ? (a.by === 'letter' ? units : fillParams(l.text, mg.params).split(/\s+/).length) * a.stagger : 0;
    m = Math.max(m, l.start + (a ? a.delay + a.dur + st : 0), l.count ? l.start + l.count.delay + l.count.dur : 0);
  }
  return m;
}

// ── idle loops ───────────────────────────────────────────────────────────────
function loopState(l: MgLayer, t: number): AnimState {
  const L = l.loop;
  if (!L || L.type === 'none') return IDLE;
  const w = 2 * Math.PI * L.speed * t;
  const s = { ...IDLE };
  switch (L.type) {
    case 'pulse':
      s.sx = s.sy = 1 + L.amount * Math.sin(w);
      break;
    case 'float':
      s.dy = L.amount * Math.sin(w);
      break;
    case 'shake': {
      // deterministic jitter (same in preview and export)
      const k = Math.floor(t * 30 * Math.max(0.2, L.speed));
      const r = (n: number) => (Math.sin(n * 12.9898 + k * 78.233) * 43758.5453) % 1;
      s.dx = L.amount * 0.3 * r(1);
      s.dy = L.amount * 0.3 * r(2);
      break;
    }
    case 'spin':
      s.rot = 360 * L.speed * t;
      break;
    case 'blink':
      s.alpha = Math.sin(w) >= 0 ? 1 : 0.15;
      break;
    case 'wiggle':
      s.rot = L.amount * 60 * Math.sin(w);
      break;
  }
  return s;
}

// ── drawing ──────────────────────────────────────────────────────────────────
/** What drawMg needs from a canvas: the standard Canvas 2D API (browser or @napi-rs/canvas). */
export type MgCtx = CanvasRenderingContext2D;
export type MgImages = (src: string) => CanvasImageSource | null;

const fontCss = (l: MgLayer, H: number) => `${(l.size ?? 0.08) * H}px "${l.font ?? 'Inter ExtraBold'}", sans-serif`;

function roundRect(g: MgCtx, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.max(0, Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2));
  g.beginPath();
  g.moveTo(x + rr, y);
  g.lineTo(x + w - rr, y);
  g.arcTo(x + w, y, x + w, y + rr, rr);
  g.lineTo(x + w, y + h - rr);
  g.arcTo(x + w, y + h, x + w - rr, y + h, rr);
  g.lineTo(x + rr, y + h);
  g.arcTo(x, y + h, x, y + h - rr, rr);
  g.lineTo(x, y + rr);
  g.arcTo(x, y, x + rr, y, rr);
  g.closePath();
}

function paint(g: MgCtx, l: MgLayer, H: number, params: Record<string, string> | undefined) {
  const fill = fillParams(l.fill, params) || (l.type === 'text' ? '#ffffff' : '');
  if (l.stroke && l.stroke.width > 0) {
    g.lineWidth = l.stroke.width * H * (l.type === 'text' ? 2 : 1);
    g.strokeStyle = fillParams(l.stroke.color, params);
    g.lineJoin = 'round';
  }
  return fill;
}

/** Shadow settings (cleared before strokes on text so the outline doesn't double the shadow). */
function shadowOn(g: MgCtx, l: MgLayer, H: number, params: Record<string, string> | undefined) {
  if (!l.shadow) return;
  g.shadowColor = fillParams(l.shadow.color, params);
  g.shadowBlur = l.shadow.blur * H;
  g.shadowOffsetX = l.shadow.x * H;
  g.shadowOffsetY = l.shadow.y * H;
}
function shadowOff(g: MgCtx) {
  g.shadowColor = 'transparent';
  g.shadowBlur = 0;
  g.shadowOffsetX = 0;
  g.shadowOffsetY = 0;
}

// ── links: beats, steps, following ───────────────────────────────────────────
/** Index of the last time ≤ t in a sorted list (−1 if none). */
function lastAt(ts: number[], t: number): number {
  let lo = 0;
  let hi = ts.length - 1;
  let r = -1;
  while (lo <= hi) {
    const m = (lo + hi) >> 1;
    if (ts[m] <= t + 1e-6) {
      r = m;
      lo = m + 1;
    } else hi = m - 1;
  }
  return r;
}
/** A kick at each time: rises in 30 ms, dies away over ~0.2 s. 0 between kicks. */
export function kickAt(ts: number[], t: number): { k: number; i: number } {
  const i = lastAt(ts, t);
  if (i < 0) return { k: 0, i };
  const dt = t - ts[i];
  return { k: dt < 0.03 ? dt / 0.03 : Math.exp(-(dt - 0.03) / 0.13), i };
}
/** How many steps have happened by t (each rolls over in 0.18 s). */
export function stepsAt(ts: number[], t: number): number {
  const i = lastAt(ts, t);
  if (i < 0) return 0;
  return i + ease('out', (t - ts[i]) / 0.18);
}
/** Where a followed thing is at time t (interpolated; held before / after). */
export function followAt(keys: { t: number; x: number; y: number; s?: number }[], t: number): { x: number; y: number; s: number } {
  const i = lastAt(
    keys.map((k) => k.t),
    t,
  );
  const a = keys[Math.max(0, i)];
  const b = keys[Math.min(keys.length - 1, i + 1)];
  const p = i < 0 || b === a ? 0 : cl((t - a.t) / (b.t - a.t || 1));
  return { x: a.x + (b.x - a.x) * p, y: a.y + (b.y - a.y) * p, s: (a.s ?? 1) + ((b.s ?? 1) - (a.s ?? 1)) * p };
}
/** How far a following graphic has moved at clip time `rel` (frame fractions), for the selection box. */
export function mgFollowOffset(mg: Mg, start: number, rel: number): { dx: number; dy: number } {
  const f = mgLocal(mg, start).link?.follow;
  if (!f?.keys.length) return { dx: 0, dy: 0 };
  const o = followAt(f.keys, rel);
  const r = followAt(f.keys, f.ref ?? 0);
  return { dx: o.x - r.x, dy: o.y - r.y };
}
const localCache = new WeakMap<Mg, { start: number; mg: Mg }>();
/** The graphic with its linked (timeline) times moved into clip time. */
export function mgLocal(mg: Mg, start: number): Mg {
  if (!mg.link && !mg.layers.some((l) => l.count?.at?.length)) return mg;
  const hit = localCache.get(mg);
  if (hit && hit.start === start) return hit.mg;
  const sh = (ts: number[]) => ts.map((x) => x - start);
  const out: Mg = {
    ...mg,
    layers: mg.layers.map((l) => (l.count?.at?.length ? { ...l, count: { ...l.count, at: sh(l.count.at) } } : l)),
    link: mg.link && {
      beat: mg.link.beat && { ...mg.link.beat, times: sh(mg.link.beat.times) },
      follow: mg.link.follow && { ...mg.link.follow, keys: mg.link.follow.keys.map((k) => ({ ...k, t: k.t - start })), ref: mg.link.follow.ref == null ? undefined : mg.link.follow.ref - start },
    },
  };
  localCache.set(mg, { start, mg: out });
  return out;
}

/** The text a layer shows (params filled, {n} counted, upper-cased). */
export function layerText(l: MgLayer, t: number, params: Record<string, string> | undefined): string {
  let s = fillParams(l.text, params);
  if (l.count) {
    const c = l.count;
    const p = c.param ? params?.[c.param]?.trim() : '';
    const target = p && Number.isFinite(Number(p)) ? Number(p) : c.to;
    const v = c.at?.length ? c.from + (c.by ?? 1) * stepsAt(c.at, t) : c.from + (target - c.from) * ease('out', (t - l.start - c.delay) / (c.dur || 1e-9));
    s = s.replace(/\{n\}/g, v.toFixed(c.decimals));
  }
  return l.upper ? s.toUpperCase() : s;
}

/** Box of a shape layer relative to its anchor (pixels). */
function boxOf(l: MgLayer, H: number) {
  const w = l.w * H;
  const h = l.h * H;
  const x0 = l.anchor === 'left' ? 0 : l.anchor === 'right' ? -w : -w / 2;
  return { x0, y0: -h / 2, w, h };
}

function applyState(g: MgCtx, s: AnimState, H: number, cx: number, cy: number) {
  g.translate(cx + s.dx * H, cy + s.dy * H);
  if (s.rot) g.rotate((s.rot * Math.PI) / 180);
  if (s.sx !== 1 || s.sy !== 1) g.scale(s.sx, s.sy);
  g.translate(-cx, -cy);
}

/** Width of a layer in pixels (text measured with its font; counters at their widest so rows don't jiggle). */
function widthPx(g: MgCtx, l: MgLayer, params: Record<string, string> | undefined, H: number): number {
  if (l.type !== 'text') return l.w * H;
  let s = layerText(l, l.start + 1e6, params);
  if (l.count) {
    const a = layerText({ ...l, count: { ...l.count, to: l.count.from, param: undefined, at: undefined } }, 1e6, params);
    if (a.length > s.length) s = a;
  }
  g.save();
  g.font = fontCss(l, H);
  const size = (l.size ?? 0.08) * H;
  const sp = (l.spacing ?? 0) * size;
  const w = Math.max(...s.split('\n').map((line) => g.measureText(line).width + sp * Math.max(0, line.length - 1)));
  g.restore();
  return w;
}

/** Apply rows, wraps and pins: each layer's x (fraction), anchor and w as they'll be drawn. */
export function resolveLayout(g: MgCtx, mg: Mg, W: number, H: number): MgLayer[] {
  if (!mg.layers.some((l) => l.row || l.wrap || l.pin)) return mg.layers;
  const out = mg.layers.map((l) => ({ ...l }));
  const byId = new Map(out.map((l) => [l.id, l]));
  const span = (l: MgLayer) => {
    const w = widthPx(g, l, mg.params, H);
    const x = l.x * W + (l.ox ?? 0) * H;
    const x0 = l.anchor === 'left' ? x : l.anchor === 'right' ? x - w : x - w / 2;
    return { x0, x1: x0 + w };
  };
  // rows
  const rows = new Map<string, MgLayer[]>();
  for (const l of out) if (l.row) rows.set(l.row, [...(rows.get(l.row) ?? []), l]);
  for (const members of rows.values()) {
    const slots: { ls: MgLayer[]; w: number; gap: number }[] = [];
    for (const l of members) {
      const last = slots[slots.length - 1];
      if (l.col && last && last.ls[0].col === l.col) {
        last.ls.push(l);
        last.w = Math.max(last.w, widthPx(g, l, mg.params, H));
      } else slots.push({ ls: [l], w: widthPx(g, l, mg.params, H), gap: slots.length ? (l.gap ?? 0.02) * H : 0 });
    }
    const total = slots.reduce((a, sl) => a + sl.gap + sl.w, 0);
    const first = members[0];
    let x = first.x * W + (first.ox ?? 0) * H - (first.anchor === 'left' ? 0 : first.anchor === 'right' ? total : total / 2);
    for (const sl of slots) {
      x += sl.gap;
      for (const l of sl.ls) {
        l.x = x / W;
        l.ox = 0;
        l.anchor = 'left';
      }
      x += sl.w;
    }
  }
  // pins, then wraps (around where things ended up)
  for (const l of out)
    if (l.pin && byId.get(l.pin)) {
      const sp = span(byId.get(l.pin)!);
      l.x = (sp.x0 + sp.x1) / 2 / W;
      l.ox = 0;
      l.anchor = 'center';
    }
  for (const l of out)
    if (l.wrap?.length) {
      const sps = l.wrap.map((id) => byId.get(id)).filter((x): x is MgLayer => !!x && x !== l).map(span);
      if (!sps.length) continue;
      const pad = (l.pad ?? 0.02) * H;
      const x0 = Math.min(...sps.map((p) => p.x0)) - pad;
      const x1 = Math.max(...sps.map((p) => p.x1)) + pad;
      l.x = x0 / W;
      l.ox = 0;
      l.anchor = 'left';
      l.w = (x1 - x0) / H;
    }
  return out;
}

/** Draw a graphic at clip time t (clip duration D) into a W×H frame. */
export function drawMg(g: MgCtx, mg: Mg, t: number, D: number, W: number, H: number, images?: MgImages) {
  const layers = resolveLayout(g, mg, W, H);
  g.save();
  linkTransform(g, mg, layers, t, W, H);
  for (const l of layers) {
    if (!layerOn(l, t, D)) continue;
    const P = layerProps(l, t);
    if (P.opacity <= 0.001) continue;
    g.save();
    g.translate(P.x * W + (l.ox ?? 0) * H, P.y * H);
    if (P.rotation) g.rotate((P.rotation * Math.PI) / 180);
    if (P.scale !== 1) g.scale(P.scale, P.scale);
    // a stepped counter pops each time it goes up
    if (l.count?.at?.length) {
      const k = kickAt(l.count.at, t).k;
      if (k > 0.001) g.scale(1 + 0.3 * k, 1 + 0.3 * k);
    }
    const idle = loopState(l, t);
    g.globalAlpha = P.opacity;
    if (l.type === 'text') drawText(g, l, mg.params, t, D, H, idle);
    else {
      const { pin, pout } = unitProgress(l, t, D, 0, 1);
      const st = combine(combine(l.in ? animState(l.in, pin, 1) : IDLE, l.out && pout > 0 ? animState(l.out, 1 - pout, -1) : IDLE), idle);
      if (st.alpha > 0.001 && st.wipe > 0.001) {
        g.globalAlpha = P.opacity * Math.min(1, st.alpha);
        const b = boxOf(l, H);
        applyState(g, st, H, b.x0 + b.w / 2, 0);
        if (st.wipe < 1) {
          g.beginPath();
          const ww = b.w * st.wipe + (l.stroke?.width ?? 0) * H;
          g.rect(st.wipeDir === 1 ? b.x0 - H : b.x0 + b.w - ww, b.y0 - H, ww + H, b.h + 2 * H);
          g.clip();
        }
        const fill = paint(g, l, H, mg.params);
        shadowOn(g, l, H, mg.params);
        if (l.type === 'image') {
          const im = l.src && images ? images(fillParams(l.src, mg.params)) : null;
          if (im) {
            if (l.radius) {
              roundRect(g, b.x0, b.y0, b.w, b.h, l.radius * H);
              g.clip();
            }
            g.drawImage(im, b.x0, b.y0, b.w, b.h);
          }
        } else {
          g.beginPath();
          if (l.type === 'rect') roundRect(g, b.x0, b.y0, b.w, b.h, (l.radius ?? 0) * H);
          else if (l.type === 'ellipse') g.ellipse(b.x0 + b.w / 2, 0, b.w / 2, b.h / 2, 0, 0, Math.PI * 2);
          else if (l.pts?.length) {
            l.pts.forEach(([px, py], i) => (i ? g.lineTo(b.x0 + px * b.w, b.y0 + py * b.h) : g.moveTo(b.x0 + px * b.w, b.y0 + py * b.h)));
            g.closePath();
          }
          if (fill) {
            g.fillStyle = fill;
            g.fill();
          }
          if (l.stroke && l.stroke.width > 0) {
            shadowOff(g);
            g.stroke();
          }
        }
      }
    }
    g.restore();
  }
  g.restore();
}

/** The whole graphic's movement from its links: following something, and kicks on the beat. */
function linkTransform(g: MgCtx, mg: Mg, layers: MgLayer[], t: number, W: number, H: number) {
  const f = mg.link?.follow;
  if (f?.keys.length) {
    // it moves with the thing, keeping where you put it relative to it at `ref` (when you drew the box)
    const o = followAt(f.keys, t);
    const r = followAt(f.keys, f.ref ?? 0);
    g.translate((o.x - r.x) * W, (o.y - r.y) * H);
    if (f.scale && r.s > 0) {
      const k = Math.max(0.2, Math.min(5, o.s / r.s));
      g.translate(o.x * W, o.y * H);
      g.scale(k, k);
      g.translate(-o.x * W, -o.y * H);
    }
  }
  const b = mg.link?.beat;
  if (b?.times.length) {
    const { k, i } = kickAt(b.times, t);
    if (k > 0.001) {
      const cx = (layers.reduce((s, l) => s + l.x * W + (l.ox ?? 0) * H, 0) / Math.max(1, layers.length)) | 0;
      const cy = (layers.reduce((s, l) => s + l.y * H, 0) / Math.max(1, layers.length)) | 0;
      const a = b.amount * k;
      if (b.type === 'pulse') {
        g.translate(cx, cy);
        g.scale(1 + a, 1 + a);
        g.translate(-cx, -cy);
      } else if (b.type === 'jump') g.translate(0, -a * 0.35 * H);
      else if (b.type === 'shake') {
        const r = (n: number) => Math.sin(n * 12.9898 + i * 78.233 + Math.floor(t * 60) * 3.17) * 0.5;
        g.translate(r(1) * a * 0.25 * H, r(2) * a * 0.25 * H);
      } else if (b.type === 'tilt') {
        g.translate(cx, cy);
        g.rotate(((i % 2 ? -1 : 1) * a * 40 * Math.PI) / 180);
        g.translate(-cx, -cy);
      }
    }
  }
}

interface Unit {
  text: string;
  x: number; // left, px from the line start
  w: number;
  line: number;
  idx: number; // character index in the whole text (typewriter)
}
/** Lay text out as units (letters / words / the whole line), measuring with the real font. */
function layout(g: MgCtx, text: string, by: 'whole' | 'word' | 'letter', spacingPx: number): { units: Unit[]; widths: number[] } {
  const lines = text.split('\n');
  const units: Unit[] = [];
  const widths: number[] = [];
  let idx = 0;
  const measure = (s: string) => g.measureText(s).width + spacingPx * s.length;
  lines.forEach((line, li) => {
    widths.push(Math.max(0, measure(line) - spacingPx));
    if (by === 'whole' && !spacingPx) units.push({ text: line, x: 0, w: widths[li], line: li, idx });
    else if (by === 'word') {
      let pos = 0;
      for (const m of line.matchAll(/\S+/g)) {
        const x = measure(line.slice(0, m.index!));
        units.push({ text: m[0], x, w: measure(m[0]) - spacingPx, line: li, idx: idx + m.index! });
        pos = m.index! + m[0].length;
      }
      void pos;
    } else
      for (let i = 0; i < line.length; i++) {
        if (line[i] === ' ' && by === 'letter') continue;
        units.push({ text: line[i], x: measure(line.slice(0, i)), w: g.measureText(line[i]).width, line: li, idx: idx + i });
      }
    idx += line.length + 1;
  });
  return { units, widths };
}

function drawText(g: MgCtx, l: MgLayer, params: Record<string, string> | undefined, t: number, D: number, H: number, idle: AnimState) {
  const text = layerText(l, t, params);
  if (!text) return;
  g.font = fontCss(l, H);
  g.textBaseline = 'middle';
  g.textAlign = 'left';
  const size = (l.size ?? 0.08) * H;
  const spacing = (l.spacing ?? 0) * size;
  const by = l.in && l.in.by !== 'whole' ? l.in.by : l.out && l.out.by !== 'whole' ? l.out.by : 'whole';
  const { units, widths } = layout(g, text, by, spacing);
  const lh = size * 1.15;
  const n0 = text.replace(/\n/g, '').length;
  const fill = paint(g, l, H, params);
  const base = g.globalAlpha;
  units.forEach((u, i) => {
    const { pin, pout } = unitProgress(l, t, D, i, units.length);
    const st = combine(combine(l.in ? animState(l.in, pin, 1) : IDLE, l.out && pout > 0 ? animState(l.out, 1 - pout, -1) : IDLE), idle);
    if (st.alpha <= 0.001 || st.wipe <= 0.001 || st.sx === 0 || st.sy === 0) return;
    // typewriter (whole text): how many characters of this unit are visible
    let s = u.text;
    if (st.chars < 1) {
      const vis = Math.floor(st.chars * (n0 + 0.999));
      const k = Math.max(0, Math.min(s.length, vis - (u.idx - u.line)));
      if (!k) return;
      s = s.slice(0, k);
    }
    const lw = widths[u.line];
    const lx = l.anchor === 'left' ? 0 : l.anchor === 'right' ? -lw : -lw / 2;
    const y = (u.line - (widths.length - 1) / 2) * lh;
    const x = lx + u.x;
    g.save();
    g.globalAlpha = base * Math.min(1, st.alpha);
    applyState(g, st, H, x + u.w / 2, y);
    if (st.wipe < 1) {
      g.beginPath();
      const ww = lw * st.wipe;
      g.rect(st.wipeDir === 1 ? lx - size : lx + lw - ww, y - lh, ww + size, lh * 2);
      g.clip();
    }
    const draw = (op: 'fill' | 'stroke') => {
      if (!spacing || s.length === 1) return op === 'fill' ? g.fillText(s, x, y) : g.strokeText(s, x, y);
      let cx = x;
      for (const ch of s) {
        if (op === 'fill') g.fillText(ch, cx, y);
        else g.strokeText(ch, cx, y);
        cx += g.measureText(ch).width + spacing;
      }
    };
    if (l.stroke && l.stroke.width > 0) {
      shadowOn(g, l, H, params);
      draw('stroke');
      shadowOff(g);
    } else shadowOn(g, l, H, params);
    g.fillStyle = fill;
    draw('fill');
    g.restore();
  });
}

/** Font family → file in resources/fonts (the export registers these; the app loads them with @font-face). */
export const MG_FONT_FILES: Record<string, string> = {
  'Inter ExtraBold': 'Inter-ExtraBold.otf',
  'Inter Bold': 'Inter-Bold.otf',
  Anton: 'Anton-Regular.ttf',
  'Bebas Neue': 'BebasNeue-Regular.ttf',
  Bangers: 'Bangers-Regular.ttf',
  'Luckiest Guy': 'LuckiestGuy-Regular.ttf',
  'Titan One': 'TitanOne-Regular.ttf',
  Bungee: 'Bungee-Regular.ttf',
  'Archivo Black': 'ArchivoBlack-Regular.ttf',
  'Rubik Mono One': 'RubikMonoOne-Regular.ttf',
  'Poppins Black': 'Poppins-Black.ttf',
  Righteous: 'Righteous-Regular.ttf',
  'Permanent Marker': 'PermanentMarker-Regular.ttf',
  Pacifico: 'Pacifico-Regular.ttf',
  Lobster: 'Lobster-Regular.ttf',
  Shrikhand: 'Shrikhand-Regular.ttf',
  'Caveat Brush': 'CaveatBrush-Regular.ttf',
  'Abril Fatface': 'AbrilFatface-Regular.ttf',
  'DM Serif Display': 'DMSerifDisplay-Regular.ttf',
  'Press Start 2P': 'PressStart2P-Regular.ttf',
  'Special Elite': 'SpecialElite-Regular.ttf',
  Creepster: 'Creepster-Regular.ttf',
};

/** The graphic's extent in pixels (layers where they sit when in place; for the transform box). */
export function mgBounds(g: MgCtx, mg: Mg, W: number, H: number): { x0: number; y0: number; x1: number; y1: number } | null {
  let b: { x0: number; y0: number; x1: number; y1: number } | null = null;
  for (const l of resolveLayout(g, mg, W, H)) {
    const w = widthPx(g, l, mg.params, H) * l.scale;
    const h = (l.type === 'text' ? (l.size ?? 0.08) * 1.15 * Math.max(1, (l.text ?? '').split('\n').length) : l.h) * H * l.scale;
    const x = l.x * W + (l.ox ?? 0) * H;
    const x0 = l.anchor === 'left' ? x : l.anchor === 'right' ? x - w : x - w / 2;
    const y0 = l.y * H - h / 2;
    b = b ? { x0: Math.min(b.x0, x0), y0: Math.min(b.y0, y0), x1: Math.max(b.x1, x0 + w), y1: Math.max(b.y1, y0 + h) } : { x0, y0, x1: x0 + w, y1: y0 + h };
  }
  return b;
}
