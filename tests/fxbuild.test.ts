import { describe, expect, it } from 'vitest';
import { buildFxClips, resolveTrigger, type EditPlan } from '../src/shared/fxbuild';
import { blinkOn, blinkRanges, cameraAt, counterValue, popScale } from '../src/shared/fx';
import { buildAss } from '../src/shared/captions';
import { addClips, emptyEdl } from '../src/shared/edl';

const words = 'okay look at those obsidian towers over there and now look at them obsidian towers again'
  .split(' ')
  .map((w, i) => ({ w, start: i * 0.5, end: i * 0.5 + 0.4 }));
const ctx = { words, markers: [{ t: 3, label: 'pickup' }, { t: 1, label: 'pickup' }], playhead: 2, selection: null, duration: 20 };

describe('triggers', () => {
  it('finds every (fuzzy) time a phrase is said', () => {
    const m = resolveTrigger({ kind: 'phrase', phrase: 'look at those obsidian towers' }, ctx);
    expect(m.map((x) => x.t)).toEqual([0.5, 5]);
    expect(m[1].label).toContain('them obsidian towers');
  });
  it('uses markers in time order, and repeats with "every"', () => {
    expect(resolveTrigger({ kind: 'markers' }, ctx).map((x) => x.t)).toEqual([1, 3]);
    expect(resolveTrigger({ kind: 'every', interval: 5, from: 0, to: 12 }, ctx).map((x) => x.t)).toEqual([0, 5, 10]);
  });
});

describe('melon example', () => {
  const plan: EditPlan = {
    understood: 'Melon icon with +1 above each pickup, bing, and a counter top-right',
    trigger: { kind: 'markers' },
    target_object: '',
    needs_region: false,
    region_prompt: '',
    notes: [],
    actions: [
      { type: 'sticker', icon: '🍉', label: '+1', anim: 'float', x: 0.5, y: 0.45 },
      { type: 'sfx', sound: 'bing' },
      { type: 'counter', icon: '🍉', x: 0.82, y: 0.06, counter_from: 'beginning' },
    ],
  };
  const built = buildFxClips(plan, [1, 3, 4.5], {
    region: null,
    duration: 10,
    icon: (i) => (i === '🍉' ? '/media/assets/melon.png' : null),
    sfxUrl: (n) => `/media/sfx/${n}.wav`,
    sfxNames: ['bing', 'pop'],
  });

  it('makes a sticker and a bing per pickup and one counter', () => {
    expect(built.clips.filter((c) => c.fx?.type === 'sticker')).toHaveLength(3);
    expect(built.clips.filter((c) => c.lane === 'A3').map((c) => c.start)).toEqual([1, 3, 4.5]);
    const counter = built.clips.find((c) => c.fx?.type === 'counter')!;
    expect([counter.start, counter.duration]).toEqual([0, 10]);
    expect(built.clips.every((c) => c.group === built.group)).toBe(true);
  });

  it('counts up at each pickup', () => {
    const counter = built.clips.find((c) => c.fx?.type === 'counter')!.fx as any;
    expect([0.5, 1, 3.2, 9].map((t) => counterValue(counter, t))).toEqual([0, 1, 2, 3]);
  });

  it('exports counter values and +1 labels as ASS events', () => {
    const ass = buildAss(addClips(emptyEdl(), built.clips));
    expect(ass.match(/Fx,,0,0,0,,\{\\an4\\pos\(\d+,\d+\)\\fs\d+[^}]*\}\d/g)).toHaveLength(4); // 0,1,2,3
    expect(ass.match(/\}\+1$/gm)).toHaveLength(3);
  });
});

describe('obsidian example', () => {
  it('blinks red twice inside the drawn region', () => {
    const plan: EditPlan = {
      understood: 'Blink the towers red twice',
      trigger: { kind: 'phrase', phrase: 'look at those obsidian towers' },
      target_object: '',
      needs_region: true,
      region_prompt: 'Drag a box around the obsidian towers',
      notes: [],
      actions: [{ type: 'flash', color: '#ff0000', count: 2, duration: 0.8, at_region: true }],
    };
    const region = { x: 0.1, y: 0.2, w: 0.3, h: 0.5 };
    const b = buildFxClips(plan, [0.5, 5], { region, duration: 20, icon: () => null, sfxUrl: () => '', sfxNames: [] });
    expect(b.clips).toHaveLength(2);
    expect((b.clips[0].fx as any).region).toEqual(region);
    expect(blinkRanges(0.5, 0.8, 2)).toEqual([
      [0.5, 0.7],
      [0.9, 1.1],
    ]);
    expect([0.1, 0.3, 0.5].map((r) => blinkOn(2, r, 0.8))).toEqual([true, false, true]);
  });
});

describe('fx maths', () => {
  it('pops and eases zoom', () => {
    expect(popScale(0)).toBeCloseTo(0.3);
    expect(popScale(0.15)).toBeCloseTo(1.15);
    expect(popScale(1)).toBe(1);
    const z = cameraAt([{ start: 1, duration: 1, fx: { type: 'zoom', scale: 1.5, x: 0.4, y: 0.5 } }], 1.5);
    expect(z.scale).toBeCloseTo(1.5);
    expect(cameraAt([{ start: 1, duration: 1, fx: { type: 'zoom', scale: 1.5, x: 0.4, y: 0.5 } }], 1.06).scale).toBeCloseTo(1.25);
  });
});

import { alignBoxes, trackAt, trackExpr } from '../src/shared/track';

describe('tracks (phase B)', () => {
  const tower = (x: number) => ({ x, y: 0.2, w: 0.1, h: 0.5 });
  const track = [
    { t: 0, boxes: [tower(0.3), tower(0.6)] },
    { t: 1, boxes: [tower(0.7), tower(0.4)] }, // detector returned them in the other order
  ];
  it('keeps box identity across keyframes and interpolates', () => {
    const a = alignBoxes(track);
    expect(a[1].boxes.map((b) => b.x)).toEqual([0.4, 0.7]);
    expect(trackAt(a, 0.5).map((b) => +b.x.toFixed(3))).toEqual([0.35, 0.65]);
  });
  it('builds a piecewise ffmpeg expression in timeline time', () => {
    const e = trackExpr([{ t: 0, boxes: [tower(0.3)] }, { t: 1, boxes: [tower(0.4)] }], 0, 5, (r) => r.x * 1000);
    expect(e).toBe('if(lt(t,5.000),300.0,if(lt(t,6.000),300.0+(100.00)*(t-5.000)/1.000,400.0))');
  });
  it('a located object turns into a tracked flash per moment (no region needed)', () => {
    const plan: EditPlan = {
      understood: 'Towers blink red twice',
      trigger: { kind: 'phrase', phrase: 'look at those obsidian towers' },
      target_object: 'obsidian towers',
      needs_region: false,
      region_prompt: '',
      notes: [],
      actions: [{ type: 'flash', color: '#ff0000', count: 2, duration: 0.8, at_region: true, offset: 0.2 }],
    };
    const b = buildFxClips(plan, [{ t: 4, track: alignBoxes(track) }], { region: null, duration: 20, icon: () => null, sfxUrl: () => '', sfxNames: [] });
    const fx = b.clips[0].fx as any;
    expect(b.clips[0].start).toBe(4.2);
    expect(fx.track[0].t).toBe(-0.2); // re-based to the clip start
    expect(fx.track[0].boxes).toHaveLength(2);
    expect(b.warnings).toEqual([]);
  });
});

import { srcToOut } from '../src/shared/track';

describe('phase C', () => {
  it('maps source boxes through the cover crop (16:9 gameplay in a 9:16 reel)', () => {
    // centre of a 1920×1080 source stays centred; width scales by the crop
    const r = srcToOut({ x: 0.45, y: 0.4, w: 0.1, h: 0.2 }, { w: 1920, h: 1080 }, { w: 1080, h: 1920 });
    expect(+(r.x + r.w / 2).toFixed(4)).toBe(0.5);
    expect(+r.w.toFixed(4)).toBe(0.316); // 0.1 × 1920×1.7778 / 1080 = 0.31605
    expect(+r.h.toFixed(4)).toBe(0.2);
    // same aspect: identity
    expect(srcToOut({ x: 0.1, y: 0.2, w: 0.3, h: 0.4 }, { w: 1920, h: 1080 }, { w: 1920, h: 1080 })).toEqual({ x: 0.1, y: 0.2, w: 0.3, h: 0.4 });
  });

  it('carries outline masks onto the flash, re-based to the clip start', () => {
    const plan: EditPlan = {
      understood: '',
      trigger: { kind: 'phrase', phrase: 'x' },
      target_object: 'towers',
      needs_region: false,
      region_prompt: '',
      notes: [],
      actions: [{ type: 'flash', count: 2, duration: 0.8, at_region: true, offset: 0.1 }],
    };
    const mask = { base: '/media/cache/vision/abc', fps: 15, count: 13, t0: 0, aspect: 16 / 9, punch: 1 };
    const b = buildFxClips(plan, [{ t: 5, track: [{ t: 0, boxes: [{ x: 0.1, y: 0.2, w: 0.1, h: 0.5 }] }], mask }], { region: null, duration: 20, icon: () => null, sfxUrl: () => '', sfxNames: [] });
    expect((b.clips[0].fx as any).mask).toEqual({ ...mask, t0: -0.1 });
    expect(b.clips[0].name).toContain('outline');
  });
});
