import { describe, expect, it } from 'vitest';
import { computeStats, cutsToShots, formatStatsLine, heuristicRole, kitId } from '../src/shared/stats';
import { pickCuts } from '../src/server/media/ffmpeg';
import { enforceRoleOrder } from '../src/server/swipe/analyze';

describe('stats', () => {
  it('matches the reference stats line format', () => {
    // ref 01: 42 s, 21 shots → 2.0 s a shot; 109 words → 2.6 words a second
    const shots = Array.from({ length: 21 }, () => ({ duration: 2 }));
    const s = computeStats(41.8, shots, 109);
    expect(formatStatsLine(s)).toBe('42 s · 21 shots · 1.99 s a shot · 28.7 cuts a minute · 2.6 words a second');
  });

  it('turns cuts into contiguous shots and drops slivers', () => {
    const shots = cutsToShots([1, 1.1, 3, 9.95], 10);
    expect(shots).toEqual([
      { start: 0, end: 1 },
      { start: 1, end: 3 },
      { start: 3, end: 10 },
    ]);
  });

  it('kit ids are 4 hex chars and stable', () => {
    expect(kitId('abc')).toMatch(/^[0-9a-f]{4}$/);
    expect(kitId('abc')).toBe(kitId('abc'));
  });

  it('heuristic roles run hook → cta', () => {
    expect(heuristicRole(0, 1, 30)).toBe('hook');
    expect(heuristicRole(29, 30, 30)).toBe('cta');
  });
});

describe('cut picking', () => {
  const frames = (spikes: Record<number, number>, base = 0) =>
    Array.from({ length: 300 }, (_, i) => ({ t: i / 30, score: spikes[i] ?? base }));

  it('finds low-contrast cuts in static footage', () => {
    expect(pickCuts(frames({ 30: 0.08, 90: 0.5, 200: 0.07 }))).toEqual([1, 3, 200 / 30]);
  });

  it('ignores modest bumps in high-motion footage', () => {
    expect(pickCuts(frames({ 100: 0.12, 150: 0.6 }, 0.05))).toEqual([5]);
  });
});

describe('role order', () => {
  it('never goes backwards', () => {
    const mk = (role: any, index: number) => ({ index, role }) as any;
    const out = enforceRoleOrder([mk('hook', 1), mk('payoff', 2), mk('setup', 3), mk('cta', 4), mk('payoff', 5)]);
    expect(out.map((s) => s.role)).toEqual(['hook', 'payoff', 'payoff', 'cta', 'cta']);
  });
});
