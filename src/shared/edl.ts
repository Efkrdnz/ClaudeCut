/**
 * EDL: the timeline document. Every edit (yours or Claude's) is a pure function EDL → EDL, so the
 * editor can undo anything and the export renders exactly what the timeline shows. Source media is
 * only ever referenced, never modified.
 */
import { z } from 'zod';
import { ColorAdjustSchema, CurvesSchema, FxSchema, HslSchema, LutRefSchema, TransDefSchema, VignetteSchema, WheelsSchema } from './fx';
const SnapEase = z.enum(['linear', 'ease', 'hold']).optional();
import { keyframes, mapSnaps, pinSnaps, PROPS, propAt, shiftKeyframes, type Prop } from './anim';

export const LANES = ['X1', 'G1', 'T2', 'T1', 'V2', 'V1', 'A1', 'A2', 'A3'] as const;
export type LaneId = (typeof LANES)[number];

export const LANE_INFO: Record<LaneId, { name: string; kind: 'effect' | 'graphic' | 'title' | 'caption' | 'video' | 'audio'; color: string }> = {
  X1: { name: 'Effects', kind: 'effect', color: '#d94f8a' },
  G1: { name: 'Graphics', kind: 'graphic', color: '#e8743b' },
  T2: { name: 'Titles', kind: 'title', color: '#d6a531' },
  T1: { name: 'Captions', kind: 'caption', color: '#9b6cf0' },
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
/** Playback speed of a clip (1 = normal). */
export const spd = (c: Pick<Clip, 'speed'>) => c.speed ?? 1;
/** Source time shown at timeline time t. */
export const srcAt = (c: Clip, t: number) => (c.in ?? 0) + (t - c.start) * spd(c);
/** How much source a clip plays. */
export const srcSpan = (c: Clip) => c.duration * spd(c);
/** Timeline time at which source time s plays. */
export const tlAt = (c: Clip, s: number) => c.start + (s - (c.in ?? 0)) / spd(c);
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
    if (x.in != null) ns = Math.max(ns, x.start - x.in / spd(x)); // can't trim before the source starts
    const d = ns - x.start;
    return {
      ...shiftKeyframes(x, d),
      start: r3(ns),
      duration: r3(end - ns),
      in: x.in != null ? r3(x.in + d * spd(x)) : undefined,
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
      in: c.in != null ? r3(c.in + left * spd(c)) : undefined,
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
  const k = spd(c) / ns; // new duration = old × k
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
