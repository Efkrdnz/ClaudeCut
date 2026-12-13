/**
 * Where speech starts and ends in a voice recording, so the dead air from pressing record / stop can be
 * cut. The threshold adapts to the recording: it sits between the room's noise floor and the voice level,
 * so a noisy mic and a quiet one both work.
 */

const FRAME_S = 0.02;

export interface Bounds {
  start: number;
  end: number;
}

/** Seconds to keep (speech plus a little padding), or null when no clear speech was found. */
export function speechBounds(samples: Float32Array, rate: number, padStart = 0.12, padEnd = 0.3): Bounds | null {
  const n = Math.round(rate * FRAME_S);
  const frames = Math.floor(samples.length / n);
  if (frames < 5) return null;
  const db: number[] = [];
  for (let f = 0; f < frames; f++) {
    let s = 0;
    for (let i = f * n; i < (f + 1) * n; i++) s += samples[i] * samples[i];
    db.push(10 * Math.log10(s / n + 1e-12));
  }
  const sorted = [...db].sort((a, b) => a - b);
  const floor = sorted[Math.floor(frames * 0.1)];
  const loud = sorted[Math.floor(frames * 0.95)];
  if (loud - floor < 12) return null; // no clear difference between voice and room: leave it alone
  const thr = floor + (loud - floor) * 0.3;
  // speech = a few loud frames in a row, so a click or a bump doesn't count
  const run = 3;
  const hot = (f: number) => db.slice(f, f + run).every((d) => d > thr);
  let first = -1;
  for (let f = 0; f + run <= frames; f++) if (hot(f)) { first = f; break; }
  let last = -1;
  for (let f = frames - run; f >= 0; f--) if (hot(f)) { last = f + run; break; }
  if (first < 0 || last <= first) return null;
  const total = samples.length / rate;
  return { start: Math.max(0, first * FRAME_S - padStart), end: Math.min(total, last * FRAME_S + padEnd) };
}
