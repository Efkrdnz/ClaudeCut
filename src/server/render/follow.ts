/**
 * Follow something in the footage for a motion graphic: the box you drew on the output frame is mapped back
 * into the picture clip's source pixels (through its crop / fit / transform), tracked there by the vision pack,
 * and each tracked box is mapped forward again to the output frame. Keys are timeline seconds.
 */
import path from 'node:path';
import { clipEnd, isPicture, LANES, srcAt, tlAt, type Clip, type Edl } from '../../shared/edl';
import { frameMap, regionToFrame } from '../../shared/track';
import type { Region } from '../../shared/fx';
import { probeMedia } from '../media/ffmpeg';
import { mediaPath } from '../media/paths';
import { packReady, packTrack } from '../vision/pack';
import type { JobCtx } from '../jobs';

/** The top picture clip at time t whose picture covers the point (x, y) of the output frame. */
async function pictureUnder(e: Edl, t: number, x: number, y: number) {
  const out = { w: e.width, h: e.height };
  const order = LANES.filter((l) => isPicture(l)); // top track first
  for (const lane of order) {
    const c = e.clips.find((k) => k.lane === lane && k.src && !/\.(png|jpe?g|webp|gif)$/i.test(k.src) && t >= k.start - 1e-3 && t < clipEnd(k));
    if (!c || e.lanes.find((l) => l.id === lane)?.hidden) continue;
    const p = await probeMedia(mediaPath(c.src!));
    if (!p.width || !p.height) continue;
    const src = { w: p.width, h: p.height };
    const r = regionToFrame({ x: 0, y: 0, w: 1, h: 1 }, frameMap(c, t - c.start, src, out), src, out);
    if (r && x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) return { c, src };
  }
  return null;
}

/** An output-frame box → source fractions of clip c at clip time rel (inverse of regionToFrame). */
function frameToSource(b: Region, c: Clip, rel: number, src: { w: number; h: number }, out: { w: number; h: number }): Region {
  const [a, bb, tx, cc, d, ty] = frameMap(c, rel, src, out).m;
  const det = a * d - bb * cc || 1e-9;
  const inv = (X: number, Y: number) => [(d * (X - tx) - bb * (Y - ty)) / det, (-cc * (X - tx) + a * (Y - ty)) / det];
  const pts = [
    [b.x, b.y],
    [b.x + b.w, b.y],
    [b.x, b.y + b.h],
    [b.x + b.w, b.y + b.h],
  ].map(([x, y]) => inv(x * out.w, y * out.h));
  const x0 = Math.max(0, Math.min(...pts.map((p) => p[0])) / src.w);
  const y0 = Math.max(0, Math.min(...pts.map((p) => p[1])) / src.h);
  const x1 = Math.min(1, Math.max(...pts.map((p) => p[0])) / src.w);
  const y1 = Math.min(1, Math.max(...pts.map((p) => p[1])) / src.h);
  return { x: x0, y: y0, w: Math.max(0.005, x1 - x0), h: Math.max(0.005, y1 - y0) };
}

export async function followForGraphic(e: Edl, from: number, to: number, at: number, box: Region, ctx: JobCtx) {
  if (!(await packReady())) throw new Error('Following needs the vision pack: Settings → AI vision → Install Lite (CPU) is enough.');
  const hit = await pictureUnder(e, at, box.x + box.w / 2, box.y + box.h / 2);
  if (!hit) throw new Error('There’s no video under that box at the playhead.');
  const { c, src } = hit;
  const out = { w: e.width, h: e.height };
  const a = Math.max(from, c.start);
  const b = Math.min(to, clipEnd(c));
  const sbox = frameToSource(box, c, at - c.start, src, out);
  const file = mediaPath(c.src!);
  const S = (t: number) => srcAt(c, t);
  const samples: { t: number; r: Region }[] = [];
  const add = (start: number, frames: { t: number; boxes: [number, number, number, number][] }[]) => {
    for (const f of frames) if (f.boxes[0]) samples.push({ t: start + f.t, r: { x: f.boxes[0][0], y: f.boxes[0][1], w: f.boxes[0][2], h: f.boxes[0][3] } });
  };
  // fixed size: tracker box sizes drift, the size follows only when asked (from the box sizes, smoothed)
  if (S(b) - S(at) > 0.05) {
    ctx.step('Following it forwards', 0.1);
    add(S(at), (await packTrack(file, S(at), S(b), { keys: [{ t: 0, boxes: [sbox] }] }, false, 15)).frames);
  }
  if (S(at) - S(a) > 0.05) {
    ctx.step('Following it backwards', 0.55);
    add(S(a), (await packTrack(file, S(a), S(at), { keys: [{ t: +(S(at) - S(a)).toFixed(3), boxes: [sbox] }], reverse: true }, false, 15)).frames);
  }
  samples.sort((p, q) => p.t - q.t);
  const area0 = box.w * box.h;
  const raw = samples
    .map((s) => {
      const tl = tlAt(c, s.t);
      const r = regionToFrame(s.r, frameMap(c, tl - c.start, src, out), src, out);
      return r ? { t: tl, x: r.x + r.w / 2, y: r.y + r.h / 2, s: Math.sqrt((r.w * r.h) / Math.max(1e-9, area0)) } : null;
    })
    .filter((k): k is { t: number; x: number; y: number; s: number } => !!k && k.t >= a - 0.05 && k.t <= b + 0.05)
    .filter((k, i, arr) => i === 0 || k.t - arr[i - 1].t > 1e-3);
  if (raw.length < 2) throw new Error('The tracker lost it straight away: draw the box around something with clear detail.');
  // light smoothing (trackers jitter by a pixel or two); size more, it drifts
  const keys = raw.map((k, i) => {
    const q = raw.slice(Math.max(0, i - 1), i + 2);
    const qs = raw.slice(Math.max(0, i - 4), i + 5);
    const avg = (f: (x: (typeof raw)[0]) => number, l: typeof raw) => l.reduce((s, x) => s + f(x), 0) / l.length;
    return { t: +k.t.toFixed(3), x: +avg((x) => x.x, q).toFixed(5), y: +avg((x) => x.y, q).toFixed(5), s: +Math.min(3, Math.max(0.33, avg((x) => x.s, qs))).toFixed(4) };
  });
  return { keys, clip: c.name ?? path.basename(c.src!) };
}
