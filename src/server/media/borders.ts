/**
 * Find the bars around the real picture in screen/game recordings: the Windows taskbar, a window's title bar,
 * black letterbox bars. Rows/columns at the edges that never change over the clip (or are black) are bars.
 */
import { spawn } from 'node:child_process';
import { ffmpegPath, probe } from './ffmpeg';

const SW = 256; // analysis width (px)

/** Grey frames (SW × sh) at the given times. */
async function greyFrames(file: string, times: number[], sw: number, sh: number): Promise<Uint8Array[]> {
  const out: Uint8Array[] = [];
  for (const t of times) {
    const buf = await new Promise<Buffer>((resolve, reject) => {
      const p = spawn(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-ss', t.toFixed(3), '-i', file, '-frames:v', '1', '-vf', `scale=${sw}:${sh}:flags=area,format=gray`, '-f', 'rawvideo', '-'], { windowsHide: true });
      const chunks: Buffer[] = [];
      p.stdout.on('data', (d: Buffer) => chunks.push(d));
      p.on('error', reject);
      p.on('close', () => resolve(Buffer.concat(chunks)));
    });
    if (buf.length === sw * sh) out.push(new Uint8Array(buf));
  }
  return out;
}

export interface Borders {
  l: number;
  t: number;
  r: number;
  b: number; // fractions of the source
  found: string[]; // what was found, e.g. "taskbar (bottom 4 %)"
  confident: boolean;
}

/** Pure part (tested): bars from grey frames. */
export function bordersFromFrames(frames: Uint8Array[], w: number, h: number): Borders {
  const none: Borders = { l: 0, t: 0, r: 0, b: 0, found: [], confident: false };
  if (frames.length < 3) return none;
  // Per-row / per-column: temporal change (mean |Δ| between frames) and brightness (max over frames)
  const rowChange = new Float64Array(h);
  const colChange = new Float64Array(w);
  const rowMax = new Float64Array(h);
  const colMax = new Float64Array(w);
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    const p = i ? frames[i - 1] : null;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const v = f[y * w + x];
        if (v > rowMax[y]) rowMax[y] = v;
        if (v > colMax[x]) colMax[x] = v;
        if (p) {
          const d = Math.abs(v - p[y * w + x]);
          rowChange[y] += d;
          colChange[x] += d;
        }
      }
    }
  }
  const n = frames.length - 1;
  for (let y = 0; y < h; y++) rowChange[y] /= n * w;
  for (let x = 0; x < w; x++) colChange[x] /= n * h;
  // How much the middle of the picture changes: bars must be far stiller than that.
  const mid = (a: Float64Array) => {
    const s = [...a.slice(Math.floor(a.length * 0.3), Math.ceil(a.length * 0.7))].sort((p, q) => p - q);
    return s[Math.floor(s.length / 2)] ?? 0;
  };
  const midRow = mid(rowChange);
  const midCol = mid(colChange);
  if (midRow < 1.2 && midCol < 1.2) return { ...none, found: ['the picture hardly changes, so the bars can’t be told apart'] };
  const stillRow = (y: number) => rowChange[y] < Math.max(0.35, midRow * 0.06) || rowMax[y] < 20;
  const stillCol = (x: number) => colChange[x] < Math.max(0.35, midCol * 0.06) || colMax[x] < 20;
  const run = (len: number, still: (i: number) => boolean, from: 'start' | 'end', cap: number) => {
    let k = 0;
    while (k < Math.floor(len * cap)) {
      const i = from === 'start' ? k : len - 1 - k;
      if (!still(i)) break;
      k++;
    }
    return k;
  };
  const t = run(h, stillRow, 'start', 0.2);
  const b = run(h, stillRow, 'end', 0.2);
  const l = run(w, stillCol, 'start', 0.25);
  const r = run(w, stillCol, 'end', 0.25);
  // ignore 1-pixel noise; add a hair so no edge of a bar remains
  const frac = (k: number, len: number) => (k >= 2 ? Math.min(0.3, (k + 0.6) / len) : 0);
  const out: Borders = { t: frac(t, h), b: frac(b, h), l: frac(l, w), r: frac(r, w), found: [], confident: true };
  const pct = (v: number) => `${Math.round(v * 100)} %`;
  const dark = (from: number, to: number, max: Float64Array) => {
    for (let i = from; i < to; i++) if (max[i] >= 20) return false;
    return true;
  };
  if (out.t) out.found.push(`${dark(0, t, rowMax) ? 'black bar' : 'title bar / static strip'} at the top (${pct(out.t)})`);
  if (out.b) out.found.push(`${dark(h - b, h, rowMax) ? 'black bar' : 'taskbar / static strip'} at the bottom (${pct(out.b)})`);
  if (out.l) out.found.push(`${dark(0, l, colMax) ? 'black bar' : 'static strip'} on the left (${pct(out.l)})`);
  if (out.r) out.found.push(`${dark(w - r, w, colMax) ? 'black bar' : 'static strip'} on the right (${pct(out.r)})`);
  return out;
}

const cache = new Map<string, Promise<Borders>>();
/** Bars of a source over [from, to] (source seconds). */
export function detectBorders(file: string, from: number, to: number): Promise<Borders> {
  const key = `${file}:${from.toFixed(1)}:${to.toFixed(1)}`;
  let p = cache.get(key);
  if (!p) {
    p = (async () => {
      const info = await probe(file);
      const sh = Math.max(16, Math.round((SW * info.height) / Math.max(1, info.width) / 2) * 2);
      const span = Math.max(0.5, to - from);
      const times = Array.from({ length: 12 }, (_, i) => from + (span * (i + 0.5)) / 12);
      return bordersFromFrames(await greyFrames(file, times, SW, sh), SW, sh);
    })();
    cache.set(key, p);
    p.catch(() => cache.delete(key));
  }
  return p;
}
