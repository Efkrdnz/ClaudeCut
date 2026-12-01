import { describe, expect, it } from 'vitest';
import { assemble, type ShotChoice } from '../src/shared/assemble';
import { edlDuration } from '../src/shared/edl';
import { spanToRanges } from '../src/shared/align';
import type { PlannedShot } from '../src/shared/types';

const plan = (index: number, slot: PlannedShot['slot'], budget: number, duration = 2): PlannedShot => ({ index, role: 'setup', slot, duration, word_budget: budget, on_screen_text: '', visual: 'settings page' });

describe('assemble', () => {
  const r1 = spanToRanges([
    { w: 'Seven', start: 10, end: 10.3 },
    { w: 'reels.', start: 10.35, end: 10.8 },
  ]).ranges;
  const shots: ShotChoice[] = [
    { plan: plan(1, 'camera', 2), video: { src: '/media/t1.mp4', audioSrc: '/media/t1.mp4', ranges: r1 }, punchIn: false, broll: null, title: 'HOOK', graphic: '', sfx: 'none' },
    { plan: plan(2, 'broll', 0, 1.5), video: null, punchIn: false, broll: null, title: '', graphic: '', sfx: 'whoosh' },
    { plan: plan(3, 'screen_recording', 2), video: { src: '/media/t1.mp4', audioSrc: '/media/t1.mp4', ranges: r1 }, punchIn: true, broll: { src: '/media/s.mp4', in: 1, name: 'screen', maxDuration: 30 }, title: '', graphic: '1/5', sfx: 'pop' },
  ];
  const e = assemble({ shots, music: { src: '/media/m.mp3', duration: 2, name: 'bed' }, captionStyle: 'bold-gold', sfxUrl: (n) => `/media/sfx/${n}.wav`, decisions: [] });
  const lane = (l: string) => e.clips.filter((c) => c.lane === l);

  it('lays shots back to back with linked voice', () => {
    expect(lane('V1').map((c) => [c.start, c.in])).toEqual([
      [0, 9.92],
      [2.52, 9.92],
    ]);
    expect(lane('A1').map((c) => c.linkId)).toEqual(lane('V1').map((c) => c.linkId));
    expect(lane('V1').every((c) => c.muted)).toBe(true);
  });

  it('holds silent shots and marks missing b-roll as a placeholder', () => {
    const ph = lane('V2').find((c) => c.placeholder);
    expect(ph?.start).toBe(1.02);
    expect(ph?.duration).toBe(1.5);
    expect(ph?.placeholder).toBe('B-roll: settings page');
  });

  it('places b-roll, captions, titles, graphics, sfx and looped music', () => {
    expect(lane('V2').find((c) => c.src)?.start).toBe(2.52);
    expect(lane('T1').map((c) => c.words!.map((w) => w.w).join(' '))).toEqual(['Seven reels.', 'Seven reels.']);
    expect(lane('T2')[0].text).toBe('HOOK');
    expect(lane('G1')[0].text).toBe('1/5');
    expect(lane('A3').map((c) => c.name)).toEqual(['whoosh', 'pop']);
    expect(lane('A2').length).toBe(2); // 3.54 s reel, 2 s bed → looped
    expect(edlDuration(e)).toBeCloseTo(3.54, 2);
  });
});
