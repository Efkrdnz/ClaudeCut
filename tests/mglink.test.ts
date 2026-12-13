import { describe, expect, it } from 'vitest';
import { followAt, kickAt, layerText, mgLocal, MgSchema, stepsAt } from '../src/shared/mg';

describe('linked graphics', () => {
  it('steps count each time passed, rolling over quickly', () => {
    const ts = [1, 2, 3];
    expect(stepsAt(ts, 0.5)).toBe(0);
    expect(stepsAt(ts, 1.5)).toBeCloseTo(1);
    expect(stepsAt(ts, 3.5)).toBeCloseTo(3);
    const mid = stepsAt(ts, 1.05);
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(1);
  });
  it('a kick peaks right after each beat and dies away', () => {
    expect(kickAt([1], 0.9).k).toBe(0);
    expect(kickAt([1], 1.03).k).toBeGreaterThan(0.9);
    expect(kickAt([1], 1.6).k).toBeLessThan(0.05);
    expect(kickAt([1, 2], 2.05).i).toBe(1);
  });
  it('follow interpolates between keys and holds at the ends', () => {
    const keys = [
      { t: 0, x: 0.2, y: 0.5, s: 1 },
      { t: 2, x: 0.6, y: 0.5, s: 2 },
    ];
    expect(followAt(keys, 1).x).toBeCloseTo(0.4);
    expect(followAt(keys, 1).s).toBeCloseTo(1.5);
    expect(followAt(keys, -1).x).toBeCloseTo(0.2);
    expect(followAt(keys, 5).x).toBeCloseTo(0.6);
  });
  it('mgLocal moves timeline times into clip time', () => {
    const mg = MgSchema.parse({
      layers: [{ id: 'n', type: 'text', x: 0.5, y: 0.5, text: '{n}', count: { from: 0, to: 0, at: [11, 12] } }],
      link: { beat: { event: 'beat', type: 'pulse', times: [10.5, 11] }, follow: { keys: [{ t: 10, x: 0.1, y: 0.1 }], ref: 10.5 } },
    });
    const l = mgLocal(mg, 10);
    expect(l.link!.beat!.times).toEqual([0.5, 1]);
    expect(l.link!.follow!.keys[0].t).toBe(0);
    expect(l.link!.follow!.ref).toBe(0.5);
    expect(l.layers[0].count!.at).toEqual([1, 2]);
    expect(mgLocal(mg, 10)).toBe(l); // cached
  });
  it('a counter on markers shows how many have passed', () => {
    const mg = MgSchema.parse({ layers: [{ id: 'n', type: 'text', x: 0.5, y: 0.5, text: 'KILLS {n}', count: { from: 0, to: 0, by: 1, at: [1, 2, 3] } }] });
    const l = mg.layers[0];
    expect(layerText(l, 0.5, {})).toBe('KILLS 0');
    expect(layerText(l, 2.5, {})).toBe('KILLS 2');
    expect(layerText(l, 9, {})).toBe('KILLS 3');
  });
});

import { buildFxClips } from '../src/shared/fxbuild';
describe('linked graphics from the chat', () => {
  it('a graphic on a located thing sits above it and follows its track', () => {
    const mg = MgSchema.parse({ layers: [{ id: 'a', type: 'rect', x: 0.5, y: 0.5, w: 0.1, h: 0.05 }] });
    const plan = { actions: [{ type: 'graphic', mg, at_region: true, duration: 2 }] } as any;
    const track = [
      { t: 0, boxes: [{ x: 0.2, y: 0.4, w: 0.1, h: 0.2 }] },
      { t: 1, boxes: [{ x: 0.6, y: 0.4, w: 0.1, h: 0.2 }] },
    ];
    const r = buildFxClips(plan, [{ t: 3, track }], { region: null, duration: 10, icon: () => null, sfxUrl: (n) => n, sfxNames: [] });
    const c = r.clips[0];
    expect(c.lane).toBe('G1');
    expect(c.tf!.x).toBeCloseTo(0.25 - 0.5);
    expect(c.tf!.y).toBeCloseTo(0.36 - 0.5);
    expect(c.mg!.link!.follow!.keys.map((k) => [k.t, k.x])).toEqual([
      [3, 0.25],
      [4, 0.65],
    ]);
    expect(c.mg!.link!.follow!.ref).toBe(3);
  });
});
