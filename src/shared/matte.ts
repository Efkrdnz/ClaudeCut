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

function inside(sh: MatteShape, u: number, v: number): boolean {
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
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let k = 0;
      let p = 0;
      for (const sy of sub)
        for (const sx of sub) {
          const u = crop.l + ((x + sx) / w) * cw;
          const v = crop.t + ((y + sy) / h) * ch;
          const inKeep = keeps.length ? keeps.some((s) => inside(s, u, v)) : true;
          if (inKeep && !removes.some((s) => inside(s, u, v))) k++;
          if (prots.some((s) => inside(s, u, v))) p++;
        }
      keep[y * w + x] = Math.round((k / 4) * 255);
      protect[y * w + x] = Math.round((p / 4) * 255);
    }
  return { keep, protect };
}

/** A binary PGM image (what the export feeds ffmpeg). */
export function pgm(bytes: Uint8Array, w: number, h: number): Uint8Array {
  const head = new TextEncoder().encode(`P5\n${w} ${h}\n255\n`);
  const out = new Uint8Array(head.length + bytes.length);
  out.set(head, 0);
  out.set(bytes, head.length);
  return out;
}
