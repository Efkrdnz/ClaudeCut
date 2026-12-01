/**
 * Tracks: where a thing is over time, as boxes (fractions of the frame) at keyframes relative to
 * the effect's start. Effects can follow a track (blink boxes, sticker anchors, zoom centre).
 * Interpolation is linear between keyframes with the same number of boxes, otherwise nearest.
 */
import { z } from 'zod';
import { RegionSchema, type Region } from './fx';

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
