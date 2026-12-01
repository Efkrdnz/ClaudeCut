import { describe, expect, it } from 'vitest';
import { cleanupEdl, quietSpans, DEFAULT_CLEANUP } from '../src/shared/cleanup';
import { addClips, emptyEdl, type Clip } from '../src/shared/edl';

// 10 s source: loud 0–3 s, quiet 3–5 s, loud 5–10 s. Speech with an "um" at 6.0–6.3.
const peaks = { rate: 10, peaks: Array.from({ length: 100 }, (_, i) => (i >= 30 && i < 50 ? 0.005 : 0.5)) };
const words = [
  { w: 'okay', start: 0.5, end: 0.9 },
  { w: 'look', start: 1.0, end: 1.3 },
  { w: 'um', start: 6.0, end: 6.3 },
  { w: 'there', start: 6.5, end: 6.9 },
];
const main = (): Clip[] => [
  { id: 'v', lane: 'V1', start: 0, duration: 10, src: '/media/g.mp4', in: 0, muted: true, linkId: 'L' },
  { id: 'a', lane: 'A1', start: 0, duration: 10, src: '/media/g.mp4', in: 0, linkId: 'L' },
  { id: 'fx', lane: 'X1', start: 7, duration: 1, fx: { type: 'shake', intensity: 0.01 } },
];
const src = new Map([['/media/g.mp4', { words, peaks }]]);

describe('clean-up', () => {
  it('finds quiet stretches in the waveform', () => {
    expect(quietSpans(peaks, 0.7)).toEqual([[3, 5]]);
  });

  it('cuts dead air and fillers, keeps linked picture+sound, ripples effects', () => {
    const { edl, report } = cleanupEdl(addClips(emptyEdl(), main()), src, DEFAULT_CLEANUP);
    const v1 = edl.clips.filter((c) => c.lane === 'V1');
    const a1 = edl.clips.filter((c) => c.lane === 'A1');
    expect(v1).toHaveLength(3);
    expect(v1.map((c) => c.linkId)).toEqual(a1.map((c) => c.linkId));
    expect(report.silences).toBe(1);
    expect(report.fillers).toBe(1);
    // removed: 3.09–4.91 (1.82 s) and 5.97–6.33 (0.36 s)
    expect(report.after).toBeCloseTo(10 - 1.82 - 0.36, 2);
    // the shake at 7 s moves back by both cuts
    expect(edl.clips.find((c) => c.id === 'fx')!.start).toBeCloseTo(7 - 1.82 - 0.36, 2);
  });

  it('speech-only keeps just the talking and can add captions', () => {
    const { edl, report } = cleanupEdl(addClips(emptyEdl(), main()), src, { ...DEFAULT_CLEANUP, silences: false, speechOnly: true, captions: true });
    expect(report.after).toBeLessThan(3);
    expect(edl.clips.filter((c) => c.lane === 'T1').flatMap((c) => c.words!.map((w) => w.w))).toEqual(['okay', 'look', 'there']);
  });
});

import { newerThan } from '../src/shared/update';
describe('update versions', () => {
  it('compares build numbers numerically', () => {
    expect(newerThan('0.1.12', '0.1.9')).toBe(true);
    expect(newerThan('v0.1.3', '0.1.3')).toBe(false);
    expect(newerThan('0.1.3', '0.1.0')).toBe(true);
    expect(newerThan('0.1.0', '0.1.0-build.2')).toBe(true);
  });
});
