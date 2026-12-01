import type { Shot, ShotRole, SwipeStats } from './types';

const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;

/** Pacing stats are always computed in code, never asked of a model. */
export function computeStats(duration: number, shots: Pick<Shot, 'duration'>[], wordCount: number): SwipeStats {
  const n = shots.length;
  return {
    duration: round(duration, 2),
    shots: n,
    avgShot: n ? round(duration / n, 2) : 0,
    // cuts = boundaries between shots
    cutsPerMin: duration > 0 ? round(((n - 1) / duration) * 60, 1) : 0,
    wordsPerSec: duration > 0 ? round(wordCount / duration, 1) : 0,
    words: wordCount,
  };
}

/** "42 s · 21 shots · 1.99 s a shot · 28.7 cuts a minute · 2.6 words a second" */
export function formatStatsLine(s: SwipeStats): string {
  return [
    `${Math.round(s.duration)} s`,
    `${s.shots} shots`,
    `${s.avgShot.toFixed(2)} s a shot`,
    `${s.cutsPerMin.toFixed(1)} cuts a minute`,
    `${s.wordsPerSec.toFixed(1)} words a second`,
  ].join(' · ');
}

export function countWords(text: string): number {
  return text.trim() ? text.trim().split(/\s+/).length : 0;
}

/** Turn cut timestamps into contiguous shots covering [0, duration]. */
export function cutsToShots(cuts: number[], duration: number, minShot = 0.25): { start: number; end: number }[] {
  const pts = [...new Set(cuts.filter((t) => t > 0 && t < duration).map((t) => round(t, 3)))].sort((a, b) => a - b);
  const bounds = [0];
  for (const t of pts) if (t - bounds[bounds.length - 1] >= minShot) bounds.push(t);
  if (duration - bounds[bounds.length - 1] < minShot && bounds.length > 1) bounds.pop();
  bounds.push(duration);
  const out: { start: number; end: number }[] = [];
  for (let i = 0; i < bounds.length - 1; i++) out.push({ start: round(bounds[i], 3), end: round(bounds[i + 1], 3) });
  return out;
}

/**
 * Position-based role guess, used only when no AI provider is configured.
 * Hook = first ~8 %, CTA = last ~7 %, setup until ~40 %, payoff after.
 */
export function heuristicRole(start: number, end: number, duration: number): ShotRole {
  const mid = (start + end) / 2 / duration;
  if (start / duration < 0.08 && mid < 0.12) return 'hook';
  if (mid > 0.93) return 'cta';
  if (mid < 0.4) return 'setup';
  return 'payoff';
}

export function kitId(seed: string): string {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  return (h >>> 0).toString(16).padStart(8, '0').slice(0, 4);
}
