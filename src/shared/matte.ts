/**
 * Garbage mattes: shapes over a clip's picture (source fractions, so they follow the footage when it's moved,
 * scaled or cropped). One rasteriser makes the masks for the preview and the export:
 *  - keep (K): white where the picture survives (inside the keep shapes, or everywhere when there are none),
 *    minus the remove shapes;
 *  - protect (P): white where the green screen key can't remove anything.
 * Final alpha = K × (P + (1 − P) × key alpha), i.e. multiply(K, screen(P, key alpha)).
 * Both masks are made in the cropped picture's space at MATTE_W wide, then Gaussian-blurred by the feather.
 */
import type { Clip } from './edl';

export type Matte = NonNullable<Clip['matte']>;
export type MatteShape = Matte['shapes'][number];
export const MATTE_W = 480;

export const matteOn = (m: Matte | undefined | null) => !!m && m.shapes.length > 0;
export const matteHasProtect = (m: Matte) => m.shapes.some((s) => s.mode === 'protect');

/** Mask size for a cropped picture of aspect `aspect` (w/h). */
export const matteSize = (aspect: number) => ({ w: MATTE_W, h: Math.max(2, Math.round(MATTE_W / Math.max(0.05, aspect))) });

/** Is source point (u, v) inside the shape? (the reference the scanline rasteriser is tested against) */
export function inside(sh: MatteShape, u: number, v: number): boolean {
  if (sh.kind === 'poly') {
    let c = false;
    const p = sh.pts;
    for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
      const [xi, yi] = p[i];
      const [xj, yj] = p[j];
      if (yi > v !== yj > v && u < ((xj - xi) * (v - yi)) / (yj - yi || 1e-12) + xi) c = !c;
    }
    return c;
  }
  const [[a, b], [c2, d]] = sh.pts;
  const x0 = Math.min(a, c2);
  const x1 = Math.max(a, c2);
  const y0 = Math.min(b, d);
  const y1 = Math.max(b, d);
  if (sh.kind === 'rect') return u >= x0 && u <= x1 && v >= y0 && v <= y1;
  const rx = (x1 - x0) / 2 || 1e-9;
  const ry = (y1 - y0) / 2 || 1e-9;
  return ((u - (x0 + x1) / 2) / rx) ** 2 + ((v - (y0 + y1) / 2) / ry) ** 2 <= 1;
}

/**
 * Rasterise the keep and protect masks (gray bytes, w×h) of a clip's matte. `crop` = the part of the source
 * the picture shows (fractions), so mask pixel (x, y) ↔ source (crop.l + x/w · width, …). 2×2 supersampled.
 */
export function rasterMatte(m: Matte, crop: { l: number; t: number; r: number; b: number }, w: number, h: number): { keep: Uint8Array; protect: Uint8Array } {
  const keep = new Uint8Array(w * h);
  const protect = new Uint8Array(w * h);
  const keeps = m.shapes.filter((s) => s.mode === 'keep');
  const removes = m.shapes.filter((s) => s.mode === 'remove');
  const prots = m.shapes.filter((s) => s.mode === 'protect');
  const cw = 1 - crop.l - crop.r;
  const ch = 1 - crop.t - crop.b;
  const sub = [0.25, 0.75];
  // Scanlines: per sub-row, each shape's inside spans (in u) are marked into per-sub-column rows, then counted.
  const marks = { k: [new Uint8Array(w), new Uint8Array(w)], r: [new Uint8Array(w), new Uint8Array(w)], p: [new Uint8Array(w), new Uint8Array(w)] };
  const fill = (rows: Uint8Array[], shapes: MatteShape[], v: number) => {
    for (const r of rows) r.fill(0);
    for (const sh of shapes)
      for (const [u0, u1] of spans(sh, v))
        for (let si = 0; si < 2; si++) {
          // sample x+sub[si] is inside when u0 <= crop.l + (x + sub)/w·cw <= u1
          const a = Math.max(0, Math.ceil(((u0 - crop.l) / cw) * w - sub[si]));
          const b = Math.min(w - 1, Math.floor(((u1 - crop.l) / cw) * w - sub[si]));
          if (b >= a) rows[si].fill(1, a, b + 1);
        }
  };
  const kc = new Uint8Array(w);
  const pc = new Uint8Array(w);
  for (let y = 0; y < h; y++) {
    kc.fill(0);
    pc.fill(0);
    for (const sy of sub) {
      const v = crop.t + ((y + sy) / h) * ch;
      if (keeps.length) fill(marks.k, keeps, v);
      fill(marks.r, removes, v);
      fill(marks.p, prots, v);
      for (let si = 0; si < 2; si++) {
        const K = marks.k[si];
        const R = marks.r[si];
        const P = marks.p[si];
        for (let x = 0; x < w; x++) {
          if ((keeps.length ? K[x] : 1) && !R[x]) kc[x]++;
          if (P[x]) pc[x]++;
        }
      }
    }
    for (let x = 0; x < w; x++) {
      keep[y * w + x] = Math.round((kc[x] / 4) * 255);
      protect[y * w + x] = Math.round((pc[x] / 4) * 255);
    }
  }
  return { keep, protect };
}

/** Where row v crosses the inside of a shape: [u0, u1] spans (polygons even-odd, like `inside`). */
function spans(sh: MatteShape, v: number): [number, number][] {
  if (sh.kind === 'poly') {
    const xs: number[] = [];
    const p = sh.pts;
    for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
      const [xi, yi] = p[i];
      const [xj, yj] = p[j];
      if (yi > v !== yj > v) xs.push(((xj - xi) * (v - yi)) / (yj - yi || 1e-12) + xi);
    }
    xs.sort((a, b) => a - b);
    const out: [number, number][] = [];
    for (let i = 0; i + 1 < xs.length; i += 2) out.push([xs[i], xs[i + 1]]);
    return out;
  }
  const [[a, b], [c2, d]] = sh.pts;
  const x0 = Math.min(a, c2);
  const x1 = Math.max(a, c2);
  const y0 = Math.min(b, d);
  const y1 = Math.max(b, d);
  if (v < y0 || v > y1) return [];
  if (sh.kind === 'rect') return [[x0, x1]];
  const rx = (x1 - x0) / 2;
  const ry = (y1 - y0) / 2 || 1e-9;
  const k = 1 - ((v - (y0 + y1) / 2) / ry) ** 2;
  if (k < 0) return [];
  const hw = rx * Math.sqrt(k);
  return [[(x0 + x1) / 2 - hw, (x0 + x1) / 2 + hw]];
}

/** A binary PGM image (what the export feeds ffmpeg). */
export function pgm(bytes: Uint8Array, w: number, h: number): Uint8Array {
  const head = new TextEncoder().encode(`P5\n${w} ${h}\n255\n`);
  const out = new Uint8Array(head.length + bytes.length);
  out.set(head, 0);
  out.set(bytes, head.length);
  return out;
}

// ── Tracking and keyframes: shapes that move ───────────────────────────────
/** Does any shape move over time (so masks are made per frame)? */
export const matteTracked = (m: Matte | undefined | null) => !!m && m.shapes.some((s) => (s.track && s.track.length > 1) || (s.keys && s.keys.length > 1));
/** Points per frame when rotoscoping (the outline of the cut-out). */
export const ROTO_POINTS = 48;
type Pt = [number, number];
type ShapeKey = NonNullable<MatteShape['keys']>[number];

/** The shape's own points at clip time rel (its keyframes, straight between them, held at the ends). */
export function keysAt(keys: ShapeKey[], rel: number): Pt[] {
  if (rel <= keys[0].t) return keys[0].pts;
  for (let i = 1; i < keys.length; i++) {
    if (rel <= keys[i].t) {
      const a = keys[i - 1];
      const b = keys[i];
      if (a.pts.length !== b.pts.length) return rel - a.t < b.t - rel ? a.pts : b.pts;
      const k = (rel - a.t) / (b.t - a.t || 1);
      return a.pts.map(([x, y], j) => [x + (b.pts[j][0] - x) * k, y + (b.pts[j][1] - y) * k] as Pt);
    }
  }
  return keys[keys.length - 1].pts;
}
/** Same time within half a frame (30 fps). */
const sameT = (a: number, b: number) => Math.abs(a - b) < 1 / 60;
/** Put the shape's points at clip time rel: a keyframe there when it's animated, otherwise just its points. */
export function setShapeAt(sh: MatteShape, rel: number, pts: Pt[]): MatteShape {
  const p = pts.map(([x, y]) => [+x.toFixed(5), +y.toFixed(5)] as Pt);
  if (!p.every(([x, y]) => Number.isFinite(x) && Number.isFinite(y))) return sh;
  if (!sh.keys?.length) return { ...sh, pts: p };
  const t = +rel.toFixed(3);
  const keys = [...sh.keys.filter((k) => !sameT(k.t, t)), { t, pts: p }].sort((a, b) => a.t - b.t);
  return { ...sh, pts: keys[0].pts, keys };
}
/** Start animating (a keyframe at rel with the shape as it is there) or remove the keyframe at rel. */
export function toggleShapeKey(sh: MatteShape, rel: number): MatteShape {
  const own = sh.keys?.length ? keysAt(sh.keys, rel) : sh.pts;
  const t = +rel.toFixed(3);
  if (!sh.keys?.length) return { ...sh, keys: [{ t, pts: own }] };
  const at = sh.keys.find((k) => sameT(k.t, t));
  if (!at) return setShapeAt(sh, rel, own);
  const keys = sh.keys.filter((k) => k !== at);
  return keys.length ? { ...sh, pts: keys[0].pts, keys } : { ...sh, pts: at.pts, keys: undefined };
}
export const shapeKeyAt = (sh: MatteShape, rel: number) => !!sh.keys?.some((k) => sameT(k.t, rel));
/** Shift keyframes and track by dt (when the clip's start is trimmed, so they stay on the same frames). */
export function shiftShape(sh: MatteShape, dt: number): MatteShape {
  return {
    ...sh,
    keys: sh.keys?.map((k) => ({ ...k, t: +(k.t + dt).toFixed(3) })),
    track: sh.track?.map((p) => [+(p[0] + dt).toFixed(3), p[1], p[2], p[3]] as [number, number, number, number]),
  };
}

/** Offset and scale of a tracked shape at clip time rel (straight lines between samples, held at the ends). */
export function trackAt(tr: [number, number, number, number][], rel: number): { dx: number; dy: number; s: number } {
  if (rel <= tr[0][0]) return { dx: tr[0][1], dy: tr[0][2], s: tr[0][3] };
  for (let i = 1; i < tr.length; i++) {
    if (rel <= tr[i][0]) {
      const a = tr[i - 1];
      const b = tr[i];
      const k = (rel - a[0]) / (b[0] - a[0] || 1);
      return { dx: a[1] + (b[1] - a[1]) * k, dy: a[2] + (b[2] - a[2]) * k, s: a[3] + (b[3] - a[3]) * k };
    }
  }
  const z = tr[tr.length - 1];
  return { dx: z[1], dy: z[2], s: z[3] };
}
/** The shape's box (source fractions). */
export function shapeBox(sh: MatteShape) {
  const xs = sh.pts.map((p) => p[0]);
  const ys = sh.pts.map((p) => p[1]);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}
/** A shape where it is at clip time rel (its keyframes, then the track on top). */
export function shapeAt(sh0: MatteShape, rel: number): MatteShape {
  const sh = sh0.keys?.length ? { ...sh0, pts: keysAt(sh0.keys, rel), keys: undefined } : sh0;
  if (!sh.track || sh.track.length < 2) return sh;
  const { dx, dy, s } = trackAt(sh.track, rel);
  const b = shapeBox(sh);
  const cx = (b.x0 + b.x1) / 2;
  const cy = (b.y0 + b.y1) / 2;
  return { ...sh, pts: sh.pts.map(([x, y]) => [cx + (x - cx) * s + dx, cy + (y - cy) * s + dy] as [number, number]), track: undefined };
}
/** Undo the track at rel: points as seen on screen → the shape's own points. */
export function untrack(sh: MatteShape, rel: number, shown: Pt[]): Pt[] {
  if (!sh.track || sh.track.length < 2) return shown;
  const { dx, dy, s } = trackAt(sh.track, rel);
  const b = shapeBox({ ...sh, pts: shown });
  const cx = (b.x0 + b.x1) / 2;
  const cy = (b.y0 + b.y1) / 2;
  return shown.map(([x, y]) => [cx - dx + (x - cx) / s, cy - dy + (y - cy) / s] as Pt);
}
/** The whole matte at clip time rel. */
export const matteAt = (m: Matte, rel: number): Matte => (matteTracked(m) ? { ...m, shapes: m.shapes.map((s) => shapeAt(s, rel)) } : m);

/**
 * Track samples from the tracker (source time, box centre and size in source fractions) → the shape's track
 * (clip time, offset, scale) relative to where the shape is drawn. `tl` maps source time → clip time.
 */
export function trackFromBoxes(sh: MatteShape, boxes: { t: number; x: number; y: number; w: number; h: number }[], tl: (srcT: number) => number, anchor: { x: number; y: number; w: number; h: number }, opts: { scale?: boolean } = {}): [number, number, number, number][] {
  // Trackers' box sizes drift even when the object doesn't change size, so size-following is opt-in
  const raw = boxes.map((b) => [tl(b.t), b.x + b.w / 2 - (anchor.x + anchor.w / 2), b.y + b.h / 2 - (anchor.y + anchor.h / 2), opts.scale ? Math.min(3, Math.max(0.33, Math.sqrt((b.w * b.h) / Math.max(1e-9, anchor.w * anchor.h)))) : 1] as [number, number, number, number]);
  raw.sort((a, b) => a[0] - b[0]);
  // a light 3-sample smoothing (trackers jitter by a pixel or two)
  return raw.map((p, i) => {
    const q = raw.slice(Math.max(0, i - 1), i + 2);
    const avg = (k: 1 | 2 | 3) => q.reduce((s, x) => s + x[k], 0) / q.length;
    return [+p[0].toFixed(3), +avg(1).toFixed(5), +avg(2).toFixed(5), +avg(3).toFixed(4)] as [number, number, number, number];
  });
}
