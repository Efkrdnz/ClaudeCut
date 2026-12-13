/**
 * EDL: the timeline document. Every edit (yours or Claude's) is a pure function EDL → EDL, so the
 * editor can undo anything and the export renders exactly what the timeline shows. Source media is
 * only ever referenced, never modified.
 */
import { z } from 'zod';
import { ColorAdjustSchema, CurvesSchema, FxSchema, HslSchema, LutRefSchema, TransDefSchema, VignetteSchema, WheelsSchema } from './fx';
const SnapEase = z.enum(['linear', 'ease', 'hold']).optional();
import { MgSchema } from './mg';
import { keyframes, mapSnaps, pinSnaps, PROPS, propAt, shiftKeyframes, type Prop } from './anim';

export const LANES = ['X1', 'G1', 'T2', 'T1', 'O6', 'O5', 'O4', 'O3', 'O2', 'O1', 'V2', 'V1', 'A1', 'A2', 'A3'] as const;
export type LaneId = (typeof LANES)[number];

export const LANE_INFO: Record<LaneId, { name: string; kind: 'effect' | 'graphic' | 'title' | 'caption' | 'video' | 'audio'; color: string }> = {
  X1: { name: 'Effects', kind: 'effect', color: '#d94f8a' },
  G1: { name: 'Graphics', kind: 'graphic', color: '#e8743b' },
  T2: { name: 'Titles', kind: 'title', color: '#d6a531' },
  T1: { name: 'Captions', kind: 'caption', color: '#9b6cf0' },
  O6: { name: 'Overlay 6', kind: 'video', color: '#a8a23a' },
  O5: { name: 'Overlay 5', kind: 'video', color: '#b4a233' },
  O4: { name: 'Overlay 4', kind: 'video', color: '#bea22d' },
  O3: { name: 'Overlay 3', kind: 'video', color: '#c9a227' },
  O2: { name: 'Overlay 2', kind: 'video', color: '#d9a03f' },
  O1: { name: 'Overlay 1', kind: 'video', color: '#e0904a' },
  V2: { name: 'B-roll', kind: 'video', color: '#4f8fd9' },
  V1: { name: 'Camera', kind: 'video', color: '#5b6b7f' },
  A1: { name: 'Voice', kind: 'audio', color: '#3fbf6a' },
  A2: { name: 'Music', kind: 'audio', color: '#2fa3a3' },
  A3: { name: 'SFX', kind: 'audio', color: '#c85fa8' },
};

const Num = z.number().finite();

const KfList = z.array(z.object({ t: Num, v: Num, ease: z.enum(['linear', 'ease', 'hold']).optional() }));
const PropNums = {
  x: Num,
  y: Num,
  scale: Num,
  rotation: Num,
  opacity: Num,
  volume: Num,
  // colour (keyframeable)
  exposure: Num,
  brightness: Num,
  contrast: Num,
  saturation: Num,
  hue: Num,
  temperature: Num,
  tint: Num,
  fade: Num,
  // colour wheels (keyframeable)
  lift_x: Num,
  lift_y: Num,
  lift_l: Num,
  gamma_x: Num,
  gamma_y: Num,
  gamma_l: Num,
  gain_x: Num,
  gain_y: Num,
  gain_l: Num,
  // vignette (keyframeable)
  vig_amount: Num,
  vig_size: Num,
  vig_softness: Num,
};

export const WordSchema = z.object({ w: z.string(), start: Num, end: Num }); // timeline seconds, relative to the clip start
export const ClipSchema = z.object({
  id: z.string(),
  lane: z.enum(LANES),
  start: Num.min(0), // timeline seconds
  duration: Num.positive(),
  // media clips
  src: z.string().optional(), // media URL (/media/…)
  assetId: z.string().optional(),
  in: Num.min(0).optional(), // source seconds
  name: z.string().optional(),
  gain: Num.optional(), // dB
  muted: z.boolean().optional(),
  duck: z.boolean().optional(), // music: duck under voice
  punchIn: Num.min(1).max(2).optional(), // 1.15 = 15 % zoom
  look: z.string().optional(),
  correction: z.object({ r: Num, g: Num, b: Num, exposure: Num }).optional(),
  linkId: z.string().optional(), // V1 picture ↔ A1 voice from the same take
  // text clips
  text: z.string().optional(),
  words: z.array(WordSchema).optional(), // caption word timings
  style: z.string().optional(), // caption/title style id
  placeholder: z.string().optional(), // V2 slot still to be filled, e.g. "Screen recording: settings page"
  shot: z.number().int().optional(), // which planned shot this belongs to
  fx: FxSchema.optional(), // X1 effects
  group: z.string().optional(), // clips created together by one AI command
  // transform + keyframes (see anim.ts)
  tf: z.object(PropNums).partial().optional(), // base values
  kf: z.object(Object.fromEntries(Object.keys(PropNums).map((k) => [k, KfList])) as Record<keyof typeof PropNums, typeof KfList>).partial().optional(),
  color: ColorAdjustSchema.optional(), // colour adjustments (color.ts); keyframes in kf
  curves: CurvesSchema.optional(),
  vignette: VignetteSchema.optional(),
  wheels: WheelsSchema.optional(), // colour wheels (lift / gamma / gain)
  hsl: HslSchema.optional(), // per colour band
  lut: LutRefSchema.optional(), // imported .cube LUT (media URL) + intensity
  // snapshot keyframes: a whole curves / HSL setting at clip-relative t (anim.ts)
  snaps: z
    .object({
      curves: z.array(z.object({ t: z.number(), v: CurvesSchema, ease: SnapEase })),
      hsl: z.array(z.object({ t: z.number(), v: HslSchema, ease: SnapEase })),
    })
    .partial()
    .optional(),
  crop: z.object({ l: Num.min(0).max(0.95), t: Num.min(0).max(0.95), r: Num.min(0).max(0.95), b: Num.min(0).max(0.95) }).optional(), // fractions of the source cut off each side
  // transition from the previous clip (transitions.ts); type 'custom' carries its own definition (and the preset it came from)
  transIn: z.object({ type: z.string(), duration: Num.min(0.05).max(5), def: TransDefSchema.optional(), preset: z.string().optional() }).optional(),
  speed: Num.min(0.05).max(16).optional(), // playback speed (2 = twice as fast); duration is timeline time
  // green / blue screen removal: pixels near `color` become see-through (ffmpeg colorkey maths), green/blue spill reduced
  key: z.object({ color: z.string(), similarity: Num.min(0.01).max(1), smooth: Num.min(0).max(1), spill: Num.min(0).max(1) }).optional(),
  // garbage matte: shapes in source fractions (keep = only inside survives; remove = inside goes; protect = the key can't
  // touch inside), soft edges by `feather` (fraction of the picture width) — see matte.ts
  matte: z
    .object({
      shapes: z
        .array(
          z.object({
            kind: z.enum(['rect', 'ellipse', 'poly']),
            mode: z.enum(['keep', 'remove', 'protect']),
            pts: z.array(z.tuple([Num, Num])).min(2).max(64), // rect / ellipse: two corners; poly: the points
            // follows something: [clip time, dx, dy, scale] (source fractions; scale about the shape's centre)
            track: z.array(z.tuple([Num, Num, Num, Num])).max(20000).optional(),
            // animated by hand or rotoscoped: the points at clip times (same count as pts; straight in-betweens)
            keys: z.array(z.object({ t: Num, pts: z.array(z.tuple([Num, Num])).min(2).max(64) })).max(4000).optional(),
          }),
        )
        .max(16),
      feather: Num.min(0).max(0.2).default(0.01),
    })
    .optional(),
  // a motion graphic (Graphics track): layers drawn by mg.ts, the same way in the preview and the export
  mg: MgSchema.optional(),
  // how a picture clip mixes with what's under it (overlays: light leaks / film burns / dust on black → screen)
  blend: z.enum(['normal', 'screen', 'add', 'multiply', 'overlay', 'lighten', 'darken']).optional(),
  // speed ramp: [seconds into the clip (timeline), speed] points, straight lines between, held at the ends (replaces `speed`)
  ramp: z.array(z.tuple([Num, Num.min(0.05).max(16)])).max(32).optional(),
  // smooth slow motion: an optical-flow proxy of the source (same timing, more frames) covering source [from, to]
  flow: z.object({ src: z.string(), from: Num, to: Num, fps: Num }).optional(),
  fadeIn: Num.min(0).optional(), // seconds
  fadeOut: Num.min(0).optional(),
  textStyle: z
    .object({ font: z.string(), size: Num, color: z.string(), stroke: z.string(), strokeWidth: Num, bg: z.string(), align: z.enum(['left', 'center', 'right']) })
    .partial()
    .optional(),
});
export type Clip = z.infer<typeof ClipSchema>;

export const DecisionSchema = z.object({
  id: z.string(),
  by: z.enum(['claude', 'user', 'autocut']),
  summary: z.string(),
  clipIds: z.array(z.string()).default([]),
  at: z.string().optional(),
});
export type Decision = z.infer<typeof DecisionSchema>;

export const EdlSchema = z.object({
  version: z.literal(1),
  fps: z.number().default(30),
  width: z.number().default(1080),
  height: z.number().default(1920),
  mode: z.enum(['reel', 'pip']).default('reel'),
  pip: z.object({ corner: z.enum(['tl', 'tr', 'bl', 'br']), size: z.number().min(0.15).max(0.6) }).default({ corner: 'br', size: 0.34 }),
  captionStyle: z.string().default('bold-gold'),
  lanes: z
    .array(z.object({ id: z.enum(LANES), hidden: z.boolean().default(false), locked: z.boolean().default(false), muted: z.boolean().default(false) }))
    .default([]),
  clips: z.array(ClipSchema).default([]),
  markers: z.array(z.object({ t: Num, label: z.string() })).default([]),
  decisions: z.array(DecisionSchema).default([]),
});
export type Edl = z.infer<typeof EdlSchema>;

export function emptyEdl(): Edl {
  return EdlSchema.parse({ version: 1, lanes: LANES.map((id) => ({ id })) });
}

/** Accept whatever is stored (older/partial documents) and normalise it. */
export function normaliseEdl(raw: unknown): Edl {
  const r = EdlSchema.safeParse(raw);
  const e = r.success ? r.data : emptyEdl();
  const have = new Set(e.lanes.map((l) => l.id));
  for (const id of LANES) if (!have.has(id)) e.lanes.push({ id, hidden: false, locked: false, muted: false });
  e.lanes.sort((a, b) => LANES.indexOf(a.id) - LANES.indexOf(b.id));
  return e;
}

export const clipEnd = (c: Clip) => c.start + c.duration;
/** Crop fractions (0 = none) and whether a clip is cropped. */
export const cropOf = (c: Pick<Clip, 'crop'>) => c.crop ?? { l: 0, t: 0, r: 0, b: 0 };
export const isCropped = (c: Pick<Clip, 'crop'>) => !!c.crop && (c.crop.l > 0 || c.crop.t > 0 || c.crop.r > 0 || c.crop.b > 0);
/**
 * Picture geometry for a source of sw×sh in a W×H frame: the (cropped) picture covers the frame, or, once you
 * crop it, fits inside it (like CapCut). Returns the cropped source rect and the drawn size in frame pixels.
 */
export function pictureFit(c: Pick<Clip, 'crop' | 'punchIn'>, sw: number, sh: number, W: number, H: number) {
  const k0 = cropOf(c);
  const sx = sw * k0.l;
  const sy = sh * k0.t;
  const cw = Math.max(1, sw * (1 - k0.l - k0.r));
  const ch = Math.max(1, sh * (1 - k0.t - k0.b));
  const k = (isCropped(c) ? Math.min(W / cw, H / ch) : Math.max(W / cw, H / ch)) * (c.punchIn ?? 1);
  return { sx, sy, cw, ch, k, w: cw * k, h: ch * k };
}
// ── Speed and speed ramps ─────────────────────────────────────────────────────
export type Ramp = [number, number][];
const rampOf = (c: Pick<Clip, 'ramp'>): Ramp | null => (c.ramp && c.ramp.length ? c.ramp : null);
/** Speed of a ramp at clip time rel (held flat before the first and after the last point). */
export function rampValue(r: Ramp, rel: number): number {
  if (rel <= r[0][0]) return r[0][1];
  for (let i = 1; i < r.length; i++) {
    const [t1, v1] = r[i];
    if (rel <= t1) {
      const [t0, v0] = r[i - 1];
      return t1 > t0 ? v0 + ((v1 - v0) * (rel - t0)) / (t1 - t0) : v1;
    }
  }
  return r[r.length - 1][1];
}
/** Source seconds played from clip time 0 to rel (exact: speed is linear between points). */
export function rampInt(r: Ramp, rel: number): number {
  if (rel <= 0) return rel * r[0][1];
  let acc = 0;
  let pt = 0;
  let pv = rampValue(r, 0);
  for (const [t, v] of r) {
    if (t <= 0) continue;
    if (t >= rel) break;
    acc += ((t - pt) * (pv + v)) / 2;
    pt = t;
    pv = v;
  }
  return acc + ((rel - pt) * (pv + rampValue(r, rel))) / 2;
}
/** Average playback speed of a clip (1 = normal). */
export const spd = (c: Pick<Clip, 'speed' | 'ramp' | 'duration'>) => {
  const r = rampOf(c);
  return r ? rampInt(r, c.duration) / Math.max(1e-6, c.duration) : (c.speed ?? 1);
};
/** Speed at clip time rel. */
export const spdAt = (c: Pick<Clip, 'speed' | 'ramp'>, rel: number) => {
  const r = rampOf(c);
  return r ? rampValue(r, rel) : (c.speed ?? 1);
};
/** Source time shown at timeline time t. */
export const srcAt = (c: Clip, t: number) => {
  const r = rampOf(c);
  return (c.in ?? 0) + (r ? rampInt(r, t - c.start) : (t - c.start) * (c.speed ?? 1));
};
/** How much source a clip plays. */
export const srcSpan = (c: Clip) => {
  const r = rampOf(c);
  return r ? rampInt(r, c.duration) : c.duration * (c.speed ?? 1);
};
/** Clip time at which a ramp has played `s` source seconds (inverse of rampInt). */
export function rampInverse(r: Ramp, s: number): number {
  if (s <= 0) return s / r[0][1];
  let lo = 0;
  let hi = 1;
  while (rampInt(r, hi) < s && hi < 1e6) hi *= 2;
  for (let i = 0; i < 60; i++) {
    const m = (lo + hi) / 2;
    if (rampInt(r, m) < s) lo = m;
    else hi = m;
  }
  return (lo + hi) / 2;
}
/** Timeline time at which source time s plays. */
export const tlAt = (c: Clip, s: number) => {
  const r = rampOf(c);
  return c.start + (r ? rampInverse(r, s - (c.in ?? 0)) : (s - (c.in ?? 0)) / (c.speed ?? 1));
};
/** ffmpeg expression: clip time at which a ramp has played source seconds `x` (exact inverse, piecewise quadratic). */
export function rampInverseExpr(r: Ramp, x: string): string {
  const n = (v: number) => (v < 0 ? `(${v.toFixed(6)})` : v.toFixed(6));
  const S = r.map(([t]) => rampInt(r, t));
  const [tn, vn] = r[r.length - 1];
  let expr = `${n(tn)}+(${x}-${n(S[S.length - 1])})/${n(vn)}`;
  for (let k = r.length - 2; k >= 0; k--) {
    const [t0, v0] = r[k];
    const [t1, v1] = r[k + 1];
    const a = t1 > t0 ? (v1 - v0) / (t1 - t0) : 0;
    const seg = Math.abs(a) < 1e-9 ? `${n(t0)}+(${x}-${n(S[k])})/${n(v0)}` : `${n(t0)}+(sqrt(max(0,${n(v0 * v0)}+${n(2 * a)}*(${x}-${n(S[k])})))-${n(v0)})/${n(a)}`;
    expr = `if(lte(${x},${n(S[k + 1])}),${seg},${expr})`;
  }
  const [t0, v0] = r[0];
  return `if(lte(${x},${n(S[0])}),${n(t0)}+(${x}-${n(S[0])})/${n(v0)},${expr})`;
}
/** Frame rate a smooth slow-mo proxy needs so a 30 fps export gets a real frame every frame at `minSpeed` (max 240). */
export const flowFps = (minSpeed: number) => Math.min(240, Math.ceil(30 / Math.max(0.05, minSpeed) / 10) * 10);
/** Slowest speed a clip plays at. */
export const minSpeed = (c: Pick<Clip, 'speed' | 'ramp'>) => (c.ramp?.length ? Math.min(...c.ramp.map(([, v]) => v)) : (c.speed ?? 1));
/** The clip as rendered: its smooth slow-mo proxy in place of the source when the proxy covers what it plays. */
export function flowClip(c: Clip): Clip {
  if (!c.flow || c.in == null) return c;
  const a = srcAt(c, c.start);
  const b = srcAt(c, clipEnd(c));
  return a >= c.flow.from - 1e-3 && b <= c.flow.to + 1e-3 ? { ...c, src: c.flow.src, in: c.in - c.flow.from } : c;
}
/** Ready-made speed curves (over 0..1 of the clip), CapCut-style. */
export const RAMP_PRESETS: { id: string; label: string; shape: Ramp }[] = [
  { id: 'slow-up', label: 'Slow → speed up', shape: [[0, 0.3], [0.25, 0.3], [1, 1.6]] },
  { id: 'fast-down', label: 'Fast → slow down', shape: [[0, 1.6], [0.75, 0.3], [1, 0.3]] },
  { id: 'hero', label: 'Hero moment', shape: [[0, 1], [0.3, 1], [0.42, 0.25], [0.68, 0.25], [0.8, 1], [1, 1]] },
  { id: 'montage', label: 'Montage', shape: [[0, 2.5], [0.35, 2.5], [0.5, 0.3], [0.65, 2.5], [1, 2.5]] },
  { id: 'bullet', label: 'Bullet time', shape: [[0, 1.5], [0.35, 0.12], [0.65, 0.12], [1, 1.5]] },
  { id: 'flash-in', label: 'Flash in', shape: [[0, 5], [0.3, 1], [1, 1]] },
  { id: 'flash-out', label: 'Flash out', shape: [[0, 1], [0.7, 1], [1, 5]] },
  { id: 'jump', label: 'Jump cut', shape: [[0, 1], [0.4, 1], [0.45, 5], [0.6, 5], [0.65, 1], [1, 1]] },
];

/** A ramp moved so clip time d becomes 0 (keeps its shape; pins the speed at the new start). */
export function shiftRamp(r: Ramp, d: number): Ramp {
  const pin: [number, number] = [0, r3(rampValue(r, d))];
  return [pin, ...r.filter(([t]) => t > d + 1e-6).map(([t, v]) => [r3(t - d), v] as [number, number])];
}
/** The ramp as a shape over 0..1 of the clip (for editing and presets). */
export const rampShape = (c: Clip): Ramp | null => {
  const r = rampOf(c);
  return r ? r.filter(([t]) => t <= c.duration + 1e-6).map(([t, v]) => [Math.round((t / c.duration) * 10000) / 10000, v]) : null;
};
/** A ramp shape (over 0..1) on a clip that plays `span` seconds of source → the ramp and the clip's new length. */
export function rampFor(shape: Ramp, span: number): { ramp: Ramp; duration: number } {
  const sorted = [...shape].sort((a, b) => a[0] - b[0]).map(([p, v]) => [Math.max(0, Math.min(1, p)), Math.max(0.05, Math.min(16, v))] as [number, number]);
  const avg = rampInt(sorted, 1); // over 0..1
  const D = span / Math.max(1e-6, avg);
  return { ramp: sorted.map(([p, v]) => [r3(p * D), Math.round(v * 1000) / 1000]), duration: r3(D) };
}
export const edlDuration = (e: Edl) => e.clips.reduce((m, c) => Math.max(m, clipEnd(c)), 0);
export const r3 = (n: number) => Math.round(n * 1000) / 1000;

let counter = 0;
export const newId = () => `c${Date.now().toString(36)}${(counter++).toString(36)}${Math.random().toString(36).slice(2, 5)}`;

// ── Pure ops ─────────────────────────────────────────────────────────────────

const locked = (e: Edl, lane: LaneId) => !!e.lanes.find((l) => l.id === lane)?.locked;

export function addClips(e: Edl, clips: Clip[]): Edl {
  return { ...e, clips: [...e.clips, ...clips.filter((c) => !locked(e, c.lane)).map((c) => ({ ...c, start: r3(c.start), duration: r3(c.duration) }))] };
}

export function updateClip(e: Edl, id: string, patch: Partial<Clip>): Edl {
  return { ...e, clips: e.clips.map((c) => (c.id === id && !locked(e, c.lane) ? { ...c, ...patch } : c)) };
}

/** Move a clip (and its linked partner) by dt; clamps at 0. */
export function moveClip(e: Edl, id: string, newStart: number, newLane?: LaneId): Edl {
  const c = e.clips.find((x) => x.id === id);
  if (!c || locked(e, c.lane)) return e;
  const dt = Math.max(0, newStart) - c.start;
  return {
    ...e,
    clips: e.clips.map((x) => {
      if (x.id === id) return { ...x, start: r3(x.start + dt), lane: newLane && LANE_INFO[newLane].kind === LANE_INFO[x.lane].kind ? newLane : x.lane };
      if (c.linkId && x.linkId === c.linkId) return { ...x, start: r3(Math.max(0, x.start + dt)) };
      return x;
    }),
  };
}

/** Move several clips (and their linked partners) by the same dt; never before 0. */
export function moveMany(e: Edl, ids: string[], dt: number): Edl {
  const sel = e.clips.filter((c) => ids.includes(c.id) && !locked(e, c.lane));
  const links = new Set(sel.map((c) => c.linkId).filter(Boolean));
  const moving = e.clips.filter((c) => !locked(e, c.lane) && (ids.includes(c.id) || (c.linkId && links.has(c.linkId))));
  if (!moving.length) return e;
  const d = Math.max(dt, -Math.min(...moving.map((c) => c.start)));
  const set = new Set(moving.map((c) => c.id));
  return { ...e, clips: e.clips.map((c) => (set.has(c.id) ? { ...c, start: r3(c.start + d) } : c)) };
}

/** Trim the left or right edge to timeline time t (media clips keep their source in sync). */
export function trimClip(e: Edl, id: string, edge: 'left' | 'right', t: number, minDur = 1 / 30): Edl {
  const c = e.clips.find((x) => x.id === id);
  if (!c || locked(e, c.lane)) return e;
  const apply = (x: Clip): Clip => {
    if (edge === 'right') return { ...x, duration: r3(Math.max(minDur, t - x.start)) };
    const end = clipEnd(x);
    let ns = Math.min(end - minDur, Math.max(0, t));
    if (x.in != null) ns = Math.max(ns, x.start - x.in / spdAt(x, 0)); // can't trim before the source starts
    const d = ns - x.start;
    return {
      ...shiftKeyframes(x, d),
      start: r3(ns),
      duration: r3(end - ns),
      in: x.in != null ? r3(srcAt(x, ns)) : undefined,
      ramp: x.ramp?.length ? shiftRamp(x.ramp, d) : x.ramp,
      words: x.words?.map((w) => ({ ...w, start: r3(w.start - d), end: r3(w.end - d) })),
    };
  };
  return { ...e, clips: e.clips.map((x) => (x.id === id || (c.linkId && x.linkId === c.linkId) ? apply(x) : x)) };
}

/** Add a keyframe with the current value at rel on every animated property (so a split keeps the motion exact). */
function pinAt(c0: Clip, rel: number): Clip {
  const c = pinSnaps(c0, rel);
  if (!c.kf) return c;
  const kf: NonNullable<Clip['kf']> = { ...c.kf };
  for (const p of PROPS as readonly Prop[]) {
    const k = keyframes(c, p);
    if (!k.length || k.some((x) => Math.abs(x.t - rel) < 1e-3)) continue;
    kf[p] = [...k, { t: r3(rel), v: propAt(c, p, rel), ease: k[0].ease }].sort((a, b) => a.t - b.t);
  }
  return { ...c, kf };
}

/** Razor: split every unlocked clip (or just one lane, or the clips `only` picks) under time t. */
export function splitAt(e: Edl, t: number, only?: LaneId | ((c: Clip) => boolean)): Edl {
  const out: Clip[] = [];
  const linkMap = new Map<string, string>();
  const skip = (c: Clip) => (typeof only === 'function' ? !only(c) : !!only && c.lane !== only);
  for (const c of e.clips) {
    if (t <= c.start + 1e-3 || t >= clipEnd(c) - 1e-3 || skip(c) || locked(e, c.lane)) {
      out.push(c);
      continue;
    }
    const left = t - c.start;
    let link2: string | undefined;
    if (c.linkId) {
      link2 = linkMap.get(c.linkId) ?? newId();
      linkMap.set(c.linkId, link2);
    }
    const pinned = pinAt(c, left);
    out.push({ ...pinned, duration: r3(left), fadeOut: undefined, words: c.words?.filter((w) => w.start < left) });
    out.push({
      ...shiftKeyframes(pinned, left),
      fadeIn: undefined,
      transIn: undefined,
      id: newId(),
      start: r3(t),
      duration: r3(c.duration - left),
      in: c.in != null ? r3(srcAt(c, t)) : undefined,
      ramp: c.ramp?.length ? shiftRamp(c.ramp, left) : c.ramp,
      linkId: link2,
      words: c.words?.filter((w) => w.end > left).map((w) => ({ ...w, start: r3(Math.max(0, w.start - left)), end: r3(w.end - left) })),
    });
  }
  return { ...e, clips: out };
}

/** Delete clips (with linked partners). Ripple closes the gap on the affected lanes. */
export function deleteClips(e: Edl, ids: string[], ripple = false): Edl {
  const victims = e.clips.filter((c) => ids.includes(c.id) && !locked(e, c.lane));
  const links = new Set(victims.map((c) => c.linkId).filter(Boolean));
  const gone = new Set([...victims.map((c) => c.id), ...e.clips.filter((c) => c.linkId && links.has(c.linkId)).map((c) => c.id)]);
  let clips = e.clips.filter((c) => !gone.has(c.id));
  if (ripple) {
    for (const v of e.clips.filter((c) => gone.has(c.id))) {
      clips = clips.map((c) => (c.start >= clipEnd(v) - 1e-3 && !locked(e, c.lane) ? { ...c, start: r3(c.start - v.duration) } : c));
    }
  }
  return { ...e, clips };
}

/**
 * Change a clip's speed (and its linked sound's). The same source plays, so the clip gets shorter/longer;
 * keyframes and caption words stretch with it, and later clips on those lanes ripple to close/open the gap.
 */
export function setSpeed(e: Edl, id: string, speed: number): Edl {
  const c = e.clips.find((x) => x.id === id);
  if (!c || locked(e, c.lane)) return e;
  const ns = Math.max(0.1, Math.min(16, speed));
  const group = e.clips.filter((x) => x.id === id || (c.linkId && x.linkId === c.linkId));
  const k = spd(c) / ns; // new duration = old × k (a ramp becomes this constant speed)
  const oldEnd = Math.max(...group.map(clipEnd));
  const newEnd = c.start + c.duration * k;
  const delta = newEnd - oldEnd;
  const lanes = new Set(group.map((x) => x.lane));
  const ids = new Set(group.map((x) => x.id));
  const stretch = (x: Clip): Clip => {
    const kf = x.kf ? Object.fromEntries(Object.entries(x.kf).map(([p, ks]) => [p, ks!.map((q) => ({ ...q, t: r3(q.t * k) }))])) : undefined;
    return {
      ...mapSnaps(x, (t) => t * k),
      speed: ns === 1 ? undefined : r3(ns),
      ramp: undefined,
      duration: r3(x.duration * k),
      kf,
      words: x.words?.map((w) => ({ ...w, start: r3(w.start * k), end: r3(w.end * k) })),
      fadeIn: x.fadeIn ? Math.min(x.fadeIn, x.duration * k / 2) : x.fadeIn,
      fadeOut: x.fadeOut ? Math.min(x.fadeOut, x.duration * k / 2) : x.fadeOut,
    };
  };
  return {
    ...e,
    clips: e.clips.map((x) => {
      if (ids.has(x.id)) return stretch(x);
      if (lanes.has(x.lane) && x.start >= oldEnd - 1e-3 && !locked(e, x.lane)) return { ...x, start: r3(Math.max(0, x.start + delta)) };
      return x;
    }),
  };
}

/**
 * Speed ramp: the clip's speed follows `shape` (points over 0..1 of the clip); null = back to a steady speed.
 * The same source plays, so the clip's length changes; keyframes stretch, linked sound follows, later clips ripple.
 */
export function setRamp(e: Edl, id: string, shape: Ramp | null): Edl {
  const c = e.clips.find((x) => x.id === id);
  if (!c || locked(e, c.lane)) return e;
  if (!shape?.length) return c.ramp ? setSpeed(e, id, Math.round(spd(c) * 100) / 100) : e;
  if (shape.every(([, v]) => Math.abs(v - shape[0][1]) < 1e-3)) return setSpeed(e, id, shape[0][1]);
  const span = srcSpan(c);
  const { ramp, duration } = rampFor(shape, span);
  const group = e.clips.filter((x) => x.id === id || (c.linkId && x.linkId === c.linkId));
  const k = duration / c.duration;
  const oldEnd = Math.max(...group.map(clipEnd));
  const delta = c.start + duration - oldEnd;
  const lanes = new Set(group.map((x) => x.lane));
  const ids = new Set(group.map((x) => x.id));
  const stretch = (x: Clip): Clip => ({
    ...mapSnaps(x, (t) => t * k),
    speed: undefined,
    ramp,
    duration: r3(x.duration * k),
    kf: x.kf ? Object.fromEntries(Object.entries(x.kf).map(([p, ks]) => [p, ks!.map((q) => ({ ...q, t: r3(q.t * k) }))])) : undefined,
    words: x.words?.map((w) => ({ ...w, start: r3(w.start * k), end: r3(w.end * k) })),
    fadeIn: x.fadeIn ? Math.min(x.fadeIn, (x.duration * k) / 2) : x.fadeIn,
    fadeOut: x.fadeOut ? Math.min(x.fadeOut, (x.duration * k) / 2) : x.fadeOut,
  });
  return {
    ...e,
    clips: e.clips.map((x) => {
      if (ids.has(x.id)) return stretch(x);
      if (lanes.has(x.lane) && x.start >= oldEnd - 1e-3 && !locked(e, x.lane)) return { ...x, start: r3(Math.max(0, x.start + delta)) };
      return x;
    }),
  };
}

/** Slip: change which part of the source a clip shows without moving it. */
export function slipClip(e: Edl, id: string, newIn: number): Edl {
  const c = e.clips.find((x) => x.id === id);
  if (!c || c.in == null || locked(e, c.lane)) return e;
  const ni = r3(Math.max(0, newIn));
  return { ...e, clips: e.clips.map((x) => (x.id === id || (c.linkId && x.linkId === c.linkId) ? { ...x, in: ni } : x)) };
}

export function setLane(e: Edl, id: LaneId, patch: Partial<Edl['lanes'][number]>): Edl {
  return { ...e, lanes: e.lanes.map((l) => (l.id === id ? { ...l, ...patch } : l)) };
}

/** Clips visible at time t on a lane, top-most last. */
export const clipsAt = (e: Edl, t: number, lane: LaneId) => e.clips.filter((c) => c.lane === lane && t >= c.start && t < clipEnd(c));

/** Snap a time to nearby clip edges / playhead (within tolerance seconds). */
export function snapTime(e: Edl, t: number, tol: number, ignoreId?: string, extra: number[] = []): number {
  let best = t;
  let bestD = tol;
  const cands = [0, ...extra];
  for (const c of e.clips) if (c.id !== ignoreId) cands.push(c.start, clipEnd(c));
  for (const x of cands) {
    const d = Math.abs(x - t);
    if (d < bestD) {
      bestD = d;
      best = x;
    }
  }
  return best;
}

export type BlendMode = NonNullable<Clip['blend']>;
export const BLEND_MODES: { id: BlendMode; label: string; hint: string }[] = [
  { id: 'normal', label: 'Normal', hint: 'Covers what’s underneath' },
  { id: 'screen', label: 'Screen', hint: 'Black disappears, light adds up: light leaks, burns, flares, dust on black' },
  { id: 'add', label: 'Add', hint: 'Like screen, brighter: fire, sparks, glow' },
  { id: 'multiply', label: 'Multiply', hint: 'White disappears, dark adds up: grunge, paper, shadows' },
  { id: 'overlay', label: 'Overlay', hint: 'Mid-grey disappears: texture, contrast' },
  { id: 'lighten', label: 'Lighten', hint: 'Keeps the lighter of the two' },
  { id: 'darken', label: 'Darken', hint: 'Keeps the darker of the two' },
];
/** Canvas composite operation and ffmpeg blend mode (and the colour that does nothing in that mode). */
export const BLEND_IMPL: Record<BlendMode, { canvas: GlobalCompositeOperation; ffmpeg: string; neutral: string }> = {
  normal: { canvas: 'source-over', ffmpeg: 'normal', neutral: '0x000000' },
  screen: { canvas: 'screen', ffmpeg: 'screen', neutral: '0x000000' },
  add: { canvas: 'lighter', ffmpeg: 'addition', neutral: '0x000000' },
  multiply: { canvas: 'multiply', ffmpeg: 'multiply', neutral: '0xffffff' },
  overlay: { canvas: 'overlay', ffmpeg: 'overlay', neutral: '0x808080' },
  lighten: { canvas: 'lighten', ffmpeg: 'lighten', neutral: '0x000000' },
  darken: { canvas: 'darken', ffmpeg: 'darken', neutral: '0xffffff' },
};

/** Picture lanes, bottom to top: the main video, b-roll, then the overlay tracks. */
export const PICTURE_LANES = ['V1', 'V2', 'O1', 'O2', 'O3', 'O4', 'O5', 'O6'] as const;
export const OVERLAY_LANES = ['O1', 'O2', 'O3', 'O4', 'O5', 'O6'] as const;
export const isPicture = (lane: string) => (PICTURE_LANES as readonly string[]).includes(lane);
/** The first overlay track that's free over [start, start + dur) (O1 when all are busy). */
export function freeOverlayLane(e: Edl, start: number, dur: number): LaneId {
  for (const l of OVERLAY_LANES) if (!e.clips.some((c) => c.lane === l && c.start < start + dur - 1e-3 && clipEnd(c) > start + 1e-3)) return l;
  return 'O1';
}
export type ChromaKey = NonNullable<Clip['key']>;
export const KEY_DEFAULT: ChromaKey = { color: '#00ff00', similarity: 0.18, smooth: 0.08, spill: 0.6 };
/** Spill is reduced for green or blue keys (the colour's strongest channel). */
export function spillType(hex: string): 'green' | 'blue' | null {
  const [r, g, b] = [1, 3, 5].map((o) => parseInt(hex.slice(o, o + 2), 16));
  return g > r && g >= b ? 'green' : b > r && b > g ? 'blue' : null;
}
