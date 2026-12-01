/**
 * Tracks: where a thing is over time, as boxes (fractions of the frame) at keyframes relative to
 * the effect's start. Effects can follow a track (blink boxes, sticker anchors, zoom centre).
 * Interpolation is linear between keyframes with the same number of boxes, otherwise nearest.
 */
import { z } from 'zod';
import { RegionSchema, type Region } from './fx';
import { pictureFit, type Clip } from './edl';
import { transformAt } from './anim';

export const TrackKeySchema = z.object({ t: z.number().finite(), boxes: z.array(RegionSchema) });
export type TrackKey = z.infer<typeof TrackKeySchema>;
export type Track = TrackKey[];

const lerp = (a: number, b: number, k: number) => a + (b - a) * k;

export function trackAt(track: Track, rel: number): Region[] {
  if (!track.length) return [];
  const keys = [...track].sort((a, b) => a.t - b.t);
  if (rel <= keys[0].t) return keys[0].boxes;
  if (rel >= keys[keys.length - 1].t) return keys[keys.length - 1].boxes;
  const i = keys.findIndex((k) => k.t > rel);
  const a = keys[i - 1];
  const b = keys[i];
  if (a.boxes.length !== b.boxes.length) return rel - a.t < b.t - rel ? a.boxes : b.boxes;
  const k = (rel - a.t) / (b.t - a.t || 1);
  return a.boxes.map((p, j) => ({ x: lerp(p.x, b.boxes[j].x, k), y: lerp(p.y, b.boxes[j].y, k), w: lerp(p.w, b.boxes[j].w, k), h: lerp(p.h, b.boxes[j].h, k) }));
}

/** Union of boxes (for a single anchor point / zoom centre). */
export function unionBox(boxes: Region[]): Region | null {
  if (!boxes.length) return null;
  const x0 = Math.min(...boxes.map((b) => b.x));
  const y0 = Math.min(...boxes.map((b) => b.y));
  const x1 = Math.max(...boxes.map((b) => b.x + b.w));
  const y1 = Math.max(...boxes.map((b) => b.y + b.h));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** Keep box j consistent across keyframes by matching nearest centres (detectors return boxes in any order). */
export function alignBoxes(track: Track): Track {
  const keys = [...track].sort((a, b) => a.t - b.t);
  for (let i = 1; i < keys.length; i++) {
    const prev = keys[i - 1].boxes;
    const cur = [...keys[i].boxes];
    if (prev.length !== cur.length || cur.length < 2) continue;
    const c = (r: Region) => [r.x + r.w / 2, r.y + r.h / 2];
    const ordered: Region[] = [];
    for (const p of prev) {
      let best = 0;
      let bd = Infinity;
      cur.forEach((q, j) => {
        const d = Math.hypot(c(p)[0] - c(q)[0], c(p)[1] - c(q)[1]);
        if (d < bd) {
          bd = d;
          best = j;
        }
      });
      ordered.push(cur.splice(best, 1)[0]);
    }
    keys[i] = { ...keys[i], boxes: ordered };
  }
  return keys;
}

/**
 * Piecewise-linear ffmpeg expression for one box coordinate over time.
 * `pick(r)` reads the value (in output pixels) from a box; t0 = clip start on the timeline.
 */
export function trackExpr(track: Track, j: number, t0: number, pick: (r: Region) => number): string {
  const keys = [...track].sort((a, b) => a.t - b.t).filter((k) => k.boxes[j]);
  if (!keys.length) return '0';
  if (keys.length === 1) return pick(keys[0].boxes[j]).toFixed(1);
  // nested if(lt(t,Tk), lerp, …) from the end
  let expr = pick(keys[keys.length - 1].boxes[j]).toFixed(1);
  for (let i = keys.length - 2; i >= 0; i--) {
    const a = keys[i];
    const b = keys[i + 1];
    const ta = t0 + a.t;
    const tb = t0 + b.t;
    const va = pick(a.boxes[j]);
    const vb = pick(b.boxes[j]);
    const seg = `${va.toFixed(1)}+(${(vb - va).toFixed(2)})*(t-${ta.toFixed(3)})/${Math.max(0.001, tb - ta).toFixed(3)}`;
    expr = `if(lt(t,${tb.toFixed(3)}),${seg},${expr})`;
  }
  return `if(lt(t,${(t0 + keys[0].t).toFixed(3)}),${pick(keys[0].boxes[j]).toFixed(1)},${expr})`;
}

/**
 * Source-frame fractions → output-frame fractions, through the same cover-crop + punch-in the
 * video gets (so boxes found on a 16:9 source still land right in a 9:16 reel).
 */
export function srcToOut(r: Region, src: { w: number; h: number }, out: { w: number; h: number }, punch = 1): Region {
  const s = Math.max(out.w / src.w, out.h / src.h) * punch;
  const dw = src.w * s;
  const dh = src.h * s;
  const ox = (out.w - dw) / 2;
  const oy = (out.h - dh) / 2;
  return { x: (r.x * dw + ox) / out.w, y: (r.y * dh + oy) / out.h, w: (r.w * dw) / out.w, h: (r.h * dh) / out.h };
}

/**
 * Where a clip's source pixels land in the output frame at clip-relative time rel: the same crop, fit/cover,
 * punch-in and keyframed position / scale / rotation the preview and export use.
 * m = [a, b, tx, c, d, ty]: X = a·sx + b·sy + tx, Y = c·sx + d·sy + ty (output pixels from source pixels).
 * crop = the part of the source that is shown (source pixels).
 */
export interface FrameMap {
  m: [number, number, number, number, number, number];
  crop: { x0: number; y0: number; x1: number; y1: number };
}
export function frameMap(c: Clip, rel: number, src: { w: number; h: number }, out: { w: number; h: number }): FrameMap {
  const f = pictureFit(c, src.w, src.h, out.w, out.h);
  const tr = transformAt(c, Math.max(0, Math.min(c.duration, rel)));
  const th = (tr.rotation * Math.PI) / 180;
  const cs = Math.cos(th) * tr.scale;
  const sn = Math.sin(th) * tr.scale;
  const u0 = -f.sx * f.k - f.w / 2;
  const v0 = -f.sy * f.k - f.h / 2;
  const cx = out.w / 2 + tr.x * out.w;
  const cy = out.h / 2 + tr.y * out.h;
  return {
    m: [cs * f.k, -sn * f.k, cx + cs * u0 - sn * v0, sn * f.k, cs * f.k, cy + sn * u0 + cs * v0],
    crop: { x0: f.sx, y0: f.sy, x1: f.sx + f.cw, y1: f.sy + f.ch },
  };
}

/** A box in source fractions → output-frame fractions through a FrameMap (null when it's cropped away or off screen). */
export function regionToFrame(r: Region, fm: FrameMap, src: { w: number; h: number }, out: { w: number; h: number }): Region | null {
  const x0 = Math.max(fm.crop.x0, r.x * src.w);
  const y0 = Math.max(fm.crop.y0, r.y * src.h);
  const x1 = Math.min(fm.crop.x1, (r.x + r.w) * src.w);
  const y1 = Math.min(fm.crop.y1, (r.y + r.h) * src.h);
  if (x1 - x0 < 1 || y1 - y0 < 1) return null;
  const [a, b, tx, c, d, ty] = fm.m;
  const pts = [
    [x0, y0],
    [x1, y0],
    [x0, y1],
    [x1, y1],
  ].map(([x, y]) => [a * x + b * y + tx, c * x + d * y + ty]);
  const X0 = Math.max(0, Math.min(...pts.map((p) => p[0])));
  const Y0 = Math.max(0, Math.min(...pts.map((p) => p[1])));
  const X1 = Math.min(out.w, Math.max(...pts.map((p) => p[0])));
  const Y1 = Math.min(out.h, Math.max(...pts.map((p) => p[1])));
  if (X1 - X0 < 2 || Y1 - Y0 < 2) return null;
  return { x: X0 / out.w, y: Y0 / out.h, w: (X1 - X0) / out.w, h: (Y1 - Y0) / out.h };
}

/** Stretches of [0, dur] where box j of a track is there (the object is on screen), at `step` resolution. */
export function trackPresence(track: Track, j: number, dur: number, step = 1 / 30): [number, number][] {
  const out: [number, number][] = [];
  let from: number | null = null;
  for (let t = 0; t <= dur + 1e-9; t += step) {
    const on = !!trackAt(track, t)[j];
    if (on && from == null) from = t;
    if (!on && from != null) {
      out.push([+from.toFixed(3), +t.toFixed(3)]);
      from = null;
    }
  }
  if (from != null) out.push([+from.toFixed(3), +dur.toFixed(3)]);
  return out;
}
