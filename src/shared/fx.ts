/**
 * Effects lane (X1): stickers/icons, text pop-ups, counters, flash/blink/tint, punch zoom, shake.
 * Positions are fractions of the output frame (0..1). The same maths drives the preview canvas,
 * the ffmpeg export and the AI command builder.
 */
import { z } from 'zod';
import { LEAK_IDS, VFX_ANIM_IDS, VFX_IDS } from './vfx';

const N = z.number().finite();
export const RegionSchema = z.object({ x: N, y: N, w: N, h: N }); // top-left + size, 0..1
export type Region = z.infer<typeof RegionSchema>;

const CN = z.number().finite();
/** Colour adjustments (see color.ts). */
export const ColorAdjustSchema = z
  .object({ exposure: CN, brightness: CN, contrast: CN, saturation: CN, hue: CN, temperature: CN, tint: CN, fade: CN })
  .partial();

const Pt = z.tuple([CN, CN]);
export const CurvesSchema = z.object({ master: z.array(Pt), r: z.array(Pt), g: z.array(Pt), b: z.array(Pt) }).partial();
export const VignetteSchema = z.object({ amount: CN, size: CN, softness: CN });
const WheelSchema = z.object({ x: CN, y: CN, l: CN });
export const WheelsSchema = z.object({ lift: WheelSchema, gamma: WheelSchema, gain: WheelSchema }).partial();
const HslShiftSchema = z.object({ h: CN, s: CN, l: CN });
export const HslSchema = z.object({ red: HslShiftSchema, orange: HslShiftSchema, yellow: HslShiftSchema, green: HslShiftSchema, aqua: HslShiftSchema, blue: HslShiftSchema, purple: HslShiftSchema, magenta: HslShiftSchema }).partial();
export const LutRefSchema = z.object({ src: z.string(), name: z.string().optional(), intensity: CN });

export const FxSchema = z.discriminatedUnion('type', [
  // Adjustment layer: colours everything below it while it's on the timeline
  z.object({
    type: z.literal('adjust'),
    color: ColorAdjustSchema,
    curves: CurvesSchema.optional(),
    vignette: VignetteSchema.optional(),
    wheels: WheelsSchema.optional(),
    hsl: HslSchema.optional(),
    lut: LutRefSchema.optional(),
  }),
  z.object({
    type: z.literal('sticker'),
    image: z.string(),
    x: N,
    y: N,
    size: N.min(0.01).max(1),
    anim: z.enum(['pop', 'float', 'none']).default('pop'),
    label: z.string().max(12).optional(),
    track: z.array(z.object({ t: N, boxes: z.array(RegionSchema) })).optional(), // follow: anchor above the tracked box
  }),
  z.object({ type: z.literal('text'), text: z.string().max(80), x: N, y: N, size: N.min(16).max(300), color: z.string().default('#ffffff'), anim: z.enum(['pop', 'float', 'none']).default('pop') }),
  z.object({
    type: z.literal('counter'),
    icon: z.string().optional(), // image URL
    prefix: z.string().max(12).default(''),
    x: N,
    y: N,
    size: N.min(0.02).max(0.3), // icon width, fraction of frame width
    start: z.number().int().default(0),
    step: z.number().int().default(1),
    steps: z.array(N).default([]), // seconds from clip start where the count goes up
  }),
  z.object({
    type: z.literal('flash'),
    color: z.string().default('#ff2a2a'),
    opacity: N.min(0.05).max(1).default(0.45),
    count: z.number().int().min(0).max(20).default(2),
    // fill = see-through tint over the area; outline = a line around it (the object's shape when there's a mask)
    style: z.enum(['fill', 'outline']).default('fill'),
    region: RegionSchema.nullable().default(null),
    track: z.array(z.object({ t: N, boxes: z.array(RegionSchema) })).optional(), // boxes that move with the camera
    // Outline masks from the vision pack: PNG sequence <base>/m_00000.png … in source framing
    // space 'out': the masks are already in output-frame framing (crop / scale / position applied); edges: e_00000.png … outlines too
    mask: z
      .object({ base: z.string(), fps: N, count: z.number().int(), t0: N, aspect: N, punch: N.default(1), space: z.enum(['src', 'out']).optional(), edges: z.boolean().optional() })
      .optional(),
  }),
  z.object({ type: z.literal('zoom'), scale: N.min(1.02).max(3).default(1.25), x: N.default(0.5), y: N.default(0.5) }),
  // A picture effect (glitch, VHS, grain, …) on everything underneath while it's on the timeline (vfx.ts)
  z.object({
    type: z.literal('vfx'),
    kind: z.enum(VFX_IDS),
    amount: N.min(0).max(1).default(0.6),
    anim: z.enum(VFX_ANIM_IDS).optional(), // how the strength moves over the clip (steady when unset)
    rate: N.min(0.1).max(16).optional(), // pulses per second (anim 'pulse')
    phase: N.optional(), // seconds into the clip of the first pulse (lines pulses up with the beat)
    palette: z.enum(LEAK_IDS).optional(), // light leak colours
  }),
  z.object({ type: z.literal('shake'), intensity: N.min(0.002).max(0.08).default(0.015) }),
]);
export type Fx = z.infer<typeof FxSchema>;

export const FX_LABEL: Record<Fx['type'], string> = { adjust: 'Adjustment', sticker: 'Sticker', text: 'Text', counter: 'Counter', flash: 'Flash', zoom: 'Zoom', shake: 'Shake', vfx: 'Effect' };

/** Blink on/off: `count` blinks evenly spread over the clip; count 0 = solid tint. */
export function blinkOn(count: number, rel: number, dur: number) {
  if (count <= 0) return rel >= 0 && rel < dur;
  const period = dur / count;
  return rel >= 0 && rel < dur && rel % period < period / 2;
}
export function blinkRanges(start: number, dur: number, count: number): [number, number][] {
  if (count <= 0) return [[start, start + dur]];
  const period = dur / count;
  return Array.from({ length: count }, (_, i) => [start + i * period, start + i * period + period / 2] as [number, number]);
}

/** Pop-in scale: 0.3 → 1.15 → 1 over 0.26 s. */
export function popScale(rel: number) {
  if (rel < 0) return 0;
  if (rel < 0.15) return 0.3 + (rel / 0.15) * 0.85;
  if (rel < 0.26) return 1.15 - ((rel - 0.15) / 0.11) * 0.15;
  return 1;
}
/** ffmpeg expression of popScale in local time t. */
export const POP_EXPR = 'if(lt(t,0.15),0.3+t/0.15*0.85,if(lt(t,0.26),1.15-(t-0.15)/0.11*0.15,1))';

/** Float-up offset (fraction of height) and opacity for 'float' animation. */
export const floatDy = (rel: number) => -Math.min(rel, 1.2) * 0.07;
export const floatAlpha = (rel: number, dur: number) => (rel > dur - 0.3 ? Math.max(0, (dur - rel) / 0.3) : 1);

export function counterValue(fx: Extract<Fx, { type: 'counter' }>, rel: number) {
  return fx.start + fx.step * fx.steps.filter((s) => s <= rel + 1e-6).length;
}

/** Zoom / shake applied to the picture (video layer) at absolute time t. */
export function cameraAt(clips: { start: number; duration: number; fx?: Fx }[], t: number) {
  let scale = 1;
  let cx = 0.5;
  let cy = 0.5;
  let dx = 0;
  let dy = 0;
  for (const c of clips) {
    if (!c.fx || t < c.start || t >= c.start + c.duration) continue;
    const rel = t - c.start;
    if (c.fx.type === 'zoom') {
      // ease in 0.12 s, hold, ease out 0.12 s
      const k = Math.min(1, rel / 0.12, (c.duration - rel) / 0.12);
      scale *= 1 + (c.fx.scale - 1) * Math.max(0, k);
      cx = c.fx.x;
      cy = c.fx.y;
    } else if (c.fx.type === 'shake') {
      dx += c.fx.intensity * Math.sin(t * 53);
      dy += c.fx.intensity * Math.cos(t * 47);
    }
  }
  return { scale, cx, cy, dx, dy };
}

/** Outline thickness in output pixels for a frame W wide. */
export const outlineWidth = (W: number, H: number) => Math.max(3, Math.round(Math.min(W, H) * 0.006));
/** Mask frame index at clip-relative time rel, or -1 outside the sequence (nothing to draw). */
export function maskIndex(m: { fps: number; count: number; t0: number }, rel: number) {
  const i = Math.floor((rel - m.t0) * m.fps + 1e-6);
  return i >= 0 && i < m.count ? i : -1;
}
/** A tracked box with a little breathing room, for drawing an outline around it. */
export function outlineBox(r: Region): Region {
  const px = r.w * 0.06;
  const py = r.h * 0.06;
  const x = Math.max(0, r.x - px);
  const y = Math.max(0, r.y - py);
  return { x, y, w: Math.min(1, r.x + r.w + px) - x, h: Math.min(1, r.y + r.h + py) - y };
}

// ── Custom transitions (made by hand, by the AI, or from a preset) ───────────
/** [progress 0..1, value] points; straight lines between them, held flat before the first and after the last. */
export const CurveSchema = z.array(z.tuple([z.number().min(0).max(1), N])).min(1).max(24);
export type Curve = z.infer<typeof CurveSchema>;
export const TransSideSchema = z
  .object({
    alpha: CurveSchema, // 0..1
    x: CurveSchema, // offset, fraction of the frame width (1 = a whole frame to the right)
    y: CurveSchema, // offset, fraction of the frame height (1 = a whole frame down)
    scale: CurveSchema, // 1 = normal
    rotation: CurveSchema, // degrees
    blur: CurveSchema, // 0..1 (1 = strongly blurred)
    rgb: CurveSchema, // RGB split 0..1: red slides left, blue right (1 = 2.5 % of the width)
    glitch: CurveSchema, // 0..1: horizontal strips jump sideways at random, 20 times a second
    iris: CurveSchema, // circle reveal from the centre: radius 0..1 (1 = the whole frame shows)
    // reveal with a moving edge: dir is where the edge travels; keys = how much is shown (0..1)
    wipe: z.object({ dir: z.enum(['left', 'right', 'up', 'down']), keys: CurveSchema }),
  })
  .partial();
export type TransSide = z.infer<typeof TransSideSchema>;
export const TransDefSchema = z.object({
  name: z.string().max(40),
  ease: z.enum(['linear', 'smooth', 'in', 'out']).default('smooth'), // applied to the progress before the curves
  overlap: z.boolean().default(true), // both clips on screen during it (false = hard cut in the middle, e.g. behind a flash)
  in: TransSideSchema.default({}), // the incoming clip
  out: TransSideSchema.default({}), // the outgoing clip
  flash: z.object({ color: z.string(), keys: CurveSchema }).optional(), // a colour over both (alpha curve)
});
export type TransDef = z.infer<typeof TransDefSchema>;
