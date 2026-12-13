import { describe, expect, it } from 'vitest';
import { emptyEdl } from '../src/shared/edl';
import { formatFor, placeAsset } from '../src/shared/place';
import type { Asset } from '../src/shared/types';

const vid = (p: Partial<Asset> = {}): Asset => ({ id: 'a', kind: 'broll', url: '/media/a.mp4', name: 'clip', duration: 10, width: 1920, height: 1080, hasAudio: true, thumb: null, note: '', builtin: false, ...p });
const ok = (r: ReturnType<typeof placeAsset>) => {
  if ('error' in r) throw new Error(r.error);
  return r.edl;
};

describe('placeAsset', () => {
  it('first video goes on V1 with linked sound and sets the frame size', () => {
    const e = ok(placeAsset(emptyEdl(), vid(), 0));
    expect(e.clips.map((c) => c.lane)).toEqual(['V1', 'A1']);
    expect(e.clips[0].linkId).toBe(e.clips[1].linkId);
    expect([e.width, e.height]).toEqual([1920, 1080]);
  });
  it('portrait and square formats', () => {
    expect(formatFor(1080, 1920)).toEqual([1080, 1920]);
    expect(formatFor(1000, 1000)).toEqual([1080, 1080]);
  });
  it('frame size only follows the first picture', () => {
    let e = ok(placeAsset(emptyEdl(), vid(), 0));
    e = ok(placeAsset(e, vid({ width: 1080, height: 1920 }), 10));
    expect([e.width, e.height]).toEqual([1920, 1080]);
  });
  it('V1 busy at the playhead: b-roll cut-away on V2, 5 s', () => {
    let e = ok(placeAsset(emptyEdl(), vid(), 0));
    e = ok(placeAsset(e, vid(), 2));
    const c = e.clips[2];
    expect(c.lane).toBe('V2');
    expect(c.duration).toBe(5);
  });
  it('drop on a track uses it and refuses an occupied spot', () => {
    let e = ok(placeAsset(emptyEdl(), vid(), 0, 'O2'));
    expect(e.clips).toHaveLength(1);
    expect(e.clips[0].lane).toBe('O2');
    expect(placeAsset(e, vid(), 3, 'O2')).toHaveProperty('error');
  });
  it('sound goes to audio tracks; a drop on a picture track falls back', () => {
    const m = vid({ kind: 'music', width: null, height: null });
    const e = ok(placeAsset(emptyEdl(), m, 1, 'V2'));
    expect(e.clips[0].lane).toBe('A2');
    expect([e.width, e.height]).toEqual([1080, 1920]); // unchanged
    const f = ok(placeAsset(emptyEdl(), m, 1, 'A3'));
    expect(f.clips[0].lane).toBe('A3');
  });
  it('a still image lasts 3 s', () => {
    const img = vid({ kind: 'image', url: '/m/x.png', duration: null, hasAudio: false });
    const e = ok(placeAsset(emptyEdl(), img, 0));
    expect(e.clips[0].lane).toBe('V1');
    expect(e.clips[0].duration).toBe(3);
    expect(ok(placeAsset(e, img, 1)).clips[1].lane).toBe('V2');
  });
});
