import { describe, expect, it } from 'vitest';
import { addClips, emptyEdl, splitAt, type Clip } from '../src/shared/edl';
import { laneLayersAt, layerWindow, transLook } from '../src/shared/transitions';
import { applyTransitions, type EditPlan } from '../src/shared/fxbuild';

const A: Clip = { id: 'a', lane: 'V1', start: 0, duration: 3, src: '/m/x.mp4', in: 0 };
const B: Clip = { id: 'b', lane: 'V1', start: 3, duration: 3, src: '/m/x.mp4', in: 5, transIn: { type: 'dissolve', duration: 1 } };

describe('transitions', () => {
  it('overlap transitions extend both clips by half the length, centred on the cut', () => {
    const e = addClips(emptyEdl(), [A, B]);
    expect([layerWindow(e, e.clips[0]).to, layerWindow(e, e.clips[1]).from]).toEqual([3.5, 2.5]);
    const mid = laneLayersAt(e, 'V1', 3);
    expect(mid.layers.map((l) => l.c.id)).toEqual(['a', 'b']);
    expect(mid.layers[1].look!.alpha).toBeCloseTo(0.5);
    expect(mid.layers[0].slot).not.toBe(mid.layers[1].slot); // same file, two players
  });
  it('dips are a hard cut under a colour', () => {
    const e = addClips(emptyEdl(), [A, { ...B, transIn: { type: 'dip-black', duration: 1 } }]);
    expect(layerWindow(e, e.clips[0]).to).toBe(3);
    expect(laneLayersAt(e, 'V1', 3).dips[0].alpha).toBeCloseTo(1);
    expect(laneLayersAt(e, 'V1', 2.75).dips[0].alpha).toBeCloseTo(0.5);
  });
  it('push moves both clips; split does not copy the transition', () => {
    expect(transLook('push-left', 0.5, 'in').dx).toBeCloseTo(0.5);
    expect(transLook('push-left', 0.5, 'out').dx).toBeCloseTo(-0.5);
    const e = splitAt(addClips(emptyEdl(), [B]), 4.5);
    expect(e.clips.map((c) => !!c.transIn)).toEqual([true, false]);
  });
  it('AI: crossfades on every cut', () => {
    const e = addClips(emptyEdl(), [A, { ...B, transIn: undefined }, { ...A, id: 'c', start: 6 }]);
    const plan: EditPlan = { understood: '', trigger: { kind: 'playhead' }, target_object: '', needs_region: false, region_prompt: '', notes: [], actions: [{ type: 'transition', transition: 'dissolve', all_cuts: true, duration: 0.4 }] };
    const r = applyTransitions(e, plan, [0]);
    expect(r.changed.sort()).toEqual(['b', 'c']);
  });
});

import { audioGainAt, audioLayersAt, audioWindow } from '../src/shared/transitions';
import { pictureFit } from '../src/shared/edl';
describe('audio crossfades', () => {
  const v = (id: string, start: number, extra: Partial<Clip> = {}): Clip[] => [
    { id, lane: 'V1', start, duration: 3, src: '/m/x.mp4', in: start, linkId: id, ...extra },
    { id: `${id}a`, lane: 'A1', start, duration: 3, src: '/m/x.mp4', in: start, linkId: id },
  ];
  it('linked sound crossfades with the picture transition', () => {
    const e = addClips(emptyEdl(), [...v('a', 0), ...v('b', 3, { transIn: { type: 'push-left', duration: 1 } })]);
    const A = e.clips.find((c) => c.id === 'aa')!;
    const B = e.clips.find((c) => c.id === 'ba')!;
    expect([audioWindow(e, A).to, audioWindow(e, B).from]).toEqual([3.5, 2.5]);
    expect(audioGainAt(A, audioWindow(e, A), 3)).toBeCloseTo(0.5);
    expect(audioGainAt(B, audioWindow(e, B), 3.25)).toBeCloseTo(0.75);
    const at = audioLayersAt(e, 'A1', 3);
    expect(at.map((x) => x.c.id)).toEqual(['aa', 'ba']);
    expect(at[0].slot).not.toBe(at[1].slot);
  });
  it('dips go silent at the cut', () => {
    const e = addClips(emptyEdl(), [...v('a', 0), ...v('b', 3, { transIn: { type: 'dip-black', duration: 1 } })]);
    const B = e.clips.find((c) => c.id === 'ba')!;
    expect([3, 3.25, 3.5].map((t) => +audioGainAt(B, audioWindow(e, B), t).toFixed(2))).toEqual([0, 0.5, 1]);
  });
});
describe('crop', () => {
  it('uncropped covers, cropped fits', () => {
    expect(pictureFit({}, 1920, 1080, 1080, 1920).h).toBeCloseTo(1920);
    const f = pictureFit({ crop: { l: 0.25, r: 0.25, t: 0, b: 0 } }, 1920, 1080, 1920, 1080);
    expect([f.sx, f.cw, Math.round(f.w), Math.round(f.h)]).toEqual([480, 960, 1920, 2160].map((x, i) => (i === 2 ? 960 : i === 3 ? 1080 : x)));
  });
});
