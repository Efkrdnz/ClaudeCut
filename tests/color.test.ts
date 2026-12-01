import { describe, expect, it } from 'vitest';
import { applyAffine, colorAffine, ffmpegMixer, svgMatrix } from '../src/shared/color';
import { bordersFromFrames } from '../src/server/media/borders';
import { addClips, emptyEdl, moveMany, type Clip } from '../src/shared/edl';
import { scopeTargets } from '../src/shared/fxbuild';

describe('colour', () => {
  it('neutral is identity; B&W is grey; contrast keeps mid-grey', () => {
    expect(applyAffine(colorAffine({}), [0.2, 0.5, 0.8])).toEqual([0.2, 0.5, 0.8]);
    const [r, g, b] = applyAffine(colorAffine({ saturation: -1 }), [1, 0, 0]);
    expect(r).toBeCloseTo(g, 6);
    expect(g).toBeCloseTo(b, 6);
    expect(applyAffine(colorAffine({ contrast: 0.5 }), [0.5, 0.5, 0.5])[0]).toBeCloseTo(0.5);
    expect(applyAffine(colorAffine({ contrast: 0.5 }), [0.9, 0.9, 0.9])[0]).toBe(1); // clipped once, at the end
    const warm = applyAffine(colorAffine({ temperature: 0.5 }), [0.5, 0.5, 0.5]);
    expect(warm[0]).toBeGreaterThan(warm[2]);
  });
  it('preview matrix and export mixer carry the same numbers', () => {
    const x = colorAffine({ contrast: 0.3, brightness: 0.1, hue: 30 });
    const svg = svgMatrix(x).split(' ').map(Number);
    const mix = Object.fromEntries(ffmpegMixer(x).replace('colorchannelmixer=', '').split(':').map((kv) => kv.split('=')).map(([k, v]) => [k, Number(v)]));
    expect([svg[0], svg[1], svg[2], svg[4]]).toEqual([mix.rr, mix.rg, mix.rb, mix.ra]);
    expect([svg[10], svg[11], svg[12], svg[14]]).toEqual([mix.br, mix.bg, mix.bb, mix.ba]);
  });
});

describe('bar detection', () => {
  it('finds a static title bar and taskbar around moving game footage', () => {
    const w = 64;
    const h = 36;
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 255;
    const frames = Array.from({ length: 8 }, () => {
      const f = new Uint8Array(w * h);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) f[y * w + x] = y < 2 ? 200 : y >= h - 3 ? 60 : rnd();
      return f;
    });
    const b = bordersFromFrames(frames, w, h);
    expect(b.t).toBeGreaterThan(2 / h - 0.001);
    expect(b.t).toBeLessThan(3.2 / h);
    expect(b.b).toBeGreaterThan(3 / h - 0.001);
    expect([b.l, b.r]).toEqual([0, 0]);
    expect(b.found.join(' ')).toMatch(/top.*bottom/);
  });
  it('gives up on a still picture', () => {
    const f = new Uint8Array(64 * 36).fill(100);
    expect(bordersFromFrames([f, f, f, f], 64, 36).confident).toBe(false);
  });
});

describe('multi-select + scopes', () => {
  const clips: Clip[] = [
    { id: 'a', lane: 'V1', start: 0, duration: 2, src: '/m/game.mp4', in: 0, linkId: 'A' },
    { id: 'aa', lane: 'A1', start: 0, duration: 2, src: '/m/game.mp4', in: 0, linkId: 'A' },
    { id: 'b', lane: 'V1', start: 2, duration: 2, src: '/m/game.mp4', in: 5 },
    { id: 'c', lane: 'V2', start: 1, duration: 1, src: '/m/cam.mp4', in: 0 },
  ];
  it('moves the selection together (with linked sound)', () => {
    const e = moveMany(addClips(emptyEdl(), clips), ['a', 'c'], 1.5);
    expect(e.clips.map((c) => c.start)).toEqual([1.5, 1.5, 2, 2.5]);
    expect(moveMany(e, ['a', 'c'], -10).clips.map((c) => c.start)).toEqual([0, 0, 2, 1]);
  });
  it('same_source means every clip of that recording', () => {
    const e = addClips(emptyEdl(), clips);
    expect(scopeTargets(e, 'same_source', [], e.clips[0]).map((c) => c.id)).toEqual(['a', 'b']);
    expect(scopeTargets(e, 'all', [], null).map((c) => c.id)).toEqual(['a', 'b', 'c']);
  });
});
