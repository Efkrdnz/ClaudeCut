import { describe, expect, it } from 'vitest';
import { kfExpr, propAt, setProp, toggleKeyframe, transformAt, keyTimes, type Keyframe } from '../src/shared/anim';
import { addClips, emptyEdl, splitAt, trimClip, type Clip } from '../src/shared/edl';

const base: Clip = { id: 'v', lane: 'V2', start: 2, duration: 4, src: '/media/b.mp4', in: 0 };

// Evaluate an ffmpeg expression (if/lt subset) in JS, to check it matches the preview maths.
const evalExpr = (e: string, t: number) => Function('t', 'if_', 'lt', `return ${e.replace(/if\(/g, 'if_(')}`)(t, (c: boolean, a: number, b: number) => (c ? a : b), (a: number, b: number) => a < b);

describe('keyframes', () => {
  it('sets a base value until the property is animated, then keyframes', () => {
    let c = setProp(base, 'scale', 1, 1.5);
    expect(c.tf?.scale).toBe(1.5);
    expect(propAt(c, 'scale', 3)).toBe(1.5);
    c = toggleKeyframe(c, 'scale', 0); // ◆ at 0 s: keeps 1.5
    c = setProp(c, 'scale', 2, 0.5); // now adds a keyframe at 2 s
    expect(c.kf?.scale?.map((k) => [k.t, k.v])).toEqual([
      [0, 1.5],
      [2, 0.5],
    ]);
    expect(propAt(c, 'scale', 1)).toBeCloseTo(1.0); // eased midpoint
    expect(propAt(c, 'scale', 3)).toBe(0.5);
    expect(keyTimes(c)).toEqual([0, 2]);
  });

  it('removing the last keyframe keeps its value', () => {
    let c = toggleKeyframe(setProp(base, 'x', 0, 0.2), 'x', 1);
    c = toggleKeyframe(c, 'x', 1);
    expect(c.kf?.x).toBeUndefined();
    expect(propAt(c, 'x', 3)).toBe(0.2);
  });

  it('fades multiply opacity', () => {
    const c = { ...base, fadeIn: 1, fadeOut: 0.5, tf: { opacity: 0.8 } };
    expect(transformAt(c, 0.5).opacity).toBeCloseTo(0.4);
    expect(transformAt(c, 2).opacity).toBeCloseTo(0.8);
    expect(transformAt(c, 3.75).opacity).toBeCloseTo(0.4);
  });

  it('the ffmpeg expression matches the preview at every frame', () => {
    const k: Keyframe[] = [
      { t: 0.5, v: 0, ease: 'linear' },
      { t: 1.5, v: 1, ease: 'ease' },
      { t: 2.5, v: -0.5, ease: 'hold' },
      { t: 3, v: 2 },
    ];
    const c = { ...base, kf: { x: k } };
    const e = kfExpr(k, (v) => v * 100, 2); // timeline time, pixels
    for (let t = 2; t <= 6; t += 1 / 30) expect(evalExpr(e, t)).toBeCloseTo(propAt(c, 'x', t - 2) * 100, 4);
  });

  it('split and trim keep the animation on the same frames', () => {
    const c = { ...base, kf: { scale: [{ t: 0, v: 1, ease: 'linear' as const }, { t: 4, v: 2 }] } };
    const e = splitAt(addClips(emptyEdl(), [c]), 4); // 2 s into the clip
    const [a, b] = e.clips;
    expect(propAt(a, 'scale', 1)).toBeCloseTo(1.25);
    expect(propAt(b, 'scale', 0)).toBeCloseTo(1.5);
    expect(propAt(b, 'scale', 1)).toBeCloseTo(1.75);
    const tr = trimClip(addClips(emptyEdl(), [c]), 'v', 'left', 3).clips[0];
    expect(propAt(tr, 'scale', 0)).toBeCloseTo(1.25);
  });
});

import { applyAnimations, type EditPlan } from '../src/shared/fxbuild';
describe('AI animate action', () => {
  it('adds smooth keyframes on the clip under the moment, and can go back after a hold', () => {
    const e = addClips(emptyEdl(), [{ id: 'm', lane: 'V1', start: 0, duration: 10, src: '/media/a.mp4', in: 0 }]);
    const plan: EditPlan = { understood: '', trigger: { kind: 'times', times: [2] }, target_object: '', needs_region: false, region_prompt: '', notes: [], actions: [{ type: 'animate', target: 'picture', property: 'scale', to: 1.3, duration: 1, hold: 2 }] };
    const r = applyAnimations(e, plan, [2], null);
    const c = r.edl.clips[0];
    expect(r.changed).toEqual(['m']);
    expect([1.9, 3, 4.5, 6.5].map((t) => +propAt(c, 'scale', t).toFixed(3))).toEqual([1, 1.3, 1.3, 1]);
  });
});

import { setSpeed, srcAt } from '../src/shared/edl';
import { atempo } from '../src/server/render/export';
describe('speed', () => {
  it('2× halves the clip (and its sound), stretches keyframes and ripples the next clip', () => {
    const e = addClips(emptyEdl(), [
      { id: 'v', lane: 'V1', start: 0, duration: 4, src: '/m/a.mp4', in: 1, linkId: 'L', kf: { scale: [{ t: 2, v: 1.5 }] } },
      { id: 'a', lane: 'A1', start: 0, duration: 4, src: '/m/a.mp4', in: 1, linkId: 'L' },
      { id: 'n', lane: 'V1', start: 4, duration: 2, src: '/m/b.mp4', in: 0 },
    ]);
    const r = setSpeed(e, 'v', 2);
    const v = r.clips.find((c) => c.id === 'v')!;
    expect([v.duration, v.speed, r.clips.find((c) => c.id === 'a')!.duration, r.clips.find((c) => c.id === 'n')!.start]).toEqual([2, 2, 2, 2]);
    expect(v.kf!.scale![0].t).toBe(1);
    expect(srcAt(v, 1.5)).toBe(4); // in 1 + 1.5 s × 2
    // split keeps the source in sync
    const [p1, p2] = splitAt(r, 1).clips.filter((c) => c.lane === 'V1' && c.src === '/m/a.mp4');
    expect([p1.duration, p2.in]).toEqual([1, 3]);
  });
  it('chains atempo stages outside 0.5–2', () => {
    expect(atempo(1)).toEqual([]);
    expect(atempo(4)).toEqual(['atempo=2', 'atempo=2.0000']);
    expect(atempo(0.25)).toEqual(['atempo=0.5', 'atempo=0.5000']);
  });
});
