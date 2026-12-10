import { describe, expect, it } from 'vitest';
import { rasterMatte, type Matte } from '../src/shared/matte';

const at = (m: Uint8Array, w: number, x: number, y: number) => m[y * w + x];
const none = { l: 0, t: 0, r: 0, b: 0 };

describe('garbage matte masks', () => {
  it('keep: only inside the rectangle survives', () => {
    const m: Matte = { feather: 0, shapes: [{ kind: 'rect', mode: 'keep', pts: [[0.25, 0.25], [0.75, 0.75]] }] };
    const r = rasterMatte(m, none, 100, 100);
    expect(at(r.keep, 100, 50, 50)).toBe(255);
    expect(at(r.keep, 100, 10, 50)).toBe(0);
    expect(at(r.protect, 100, 50, 50)).toBe(0);
  });
  it('remove punches a hole; no keep shapes keeps everything else', () => {
    const m: Matte = { feather: 0, shapes: [{ kind: 'ellipse', mode: 'remove', pts: [[0.4, 0.4], [0.6, 0.6]] }] };
    const r = rasterMatte(m, none, 100, 100);
    expect(at(r.keep, 100, 50, 50)).toBe(0);
    expect(at(r.keep, 100, 5, 5)).toBe(255);
    expect(at(r.keep, 100, 41, 41)).toBe(255); // outside the circle, inside its box
  });
  it('protect marks where the key may not remove anything', () => {
    const m: Matte = { feather: 0, shapes: [{ kind: 'poly', mode: 'protect', pts: [[0.1, 0.1], [0.9, 0.1], [0.5, 0.9]] }] };
    const r = rasterMatte(m, none, 100, 100);
    expect(at(r.protect, 100, 50, 30)).toBe(255);
    expect(at(r.protect, 100, 10, 80)).toBe(0);
    expect(at(r.keep, 100, 10, 80)).toBe(255);
  });
  it('masks follow the crop (mask pixels cover only the shown part of the source)', () => {
    const m: Matte = { feather: 0, shapes: [{ kind: 'rect', mode: 'keep', pts: [[0, 0], [0.5, 1]] }] };
    // the left half of the source; the picture shows only x 0.25..0.75 → the mask's left half is kept
    const r = rasterMatte(m, { l: 0.25, t: 0, r: 0.25, b: 0 }, 100, 50);
    expect(at(r.keep, 100, 40, 25)).toBe(255);
    expect(at(r.keep, 100, 60, 25)).toBe(0);
  });
});

describe('tracked mattes', () => {
  it('a shape follows its track (offset and scale about its centre)', async () => {
    const { shapeAt } = await import('../src/shared/matte');
    const sh = { kind: 'rect' as const, mode: 'keep' as const, pts: [[0.4, 0.4], [0.6, 0.6]] as [number, number][], track: [[0, 0, 0, 1], [2, 0.2, -0.1, 2]] as [number, number, number, number][] };
    const a = shapeAt(sh, 1);
    expect(a.pts[0][0]).toBeCloseTo(0.5 + (0.4 - 0.5) * 1.5 + 0.1);
    expect(a.pts[1][1]).toBeCloseTo(0.5 + 0.1 * 1.5 - 0.05);
    expect(shapeAt(sh, 5).pts[0][0]).toBeCloseTo(0.5 - 0.2 + 0.2); // held after the end
  });
  it('tracker boxes become offsets from where the shape was drawn', async () => {
    const { trackFromBoxes } = await import('../src/shared/matte');
    const sh = { kind: 'ellipse' as const, mode: 'keep' as const, pts: [[0.1, 0.1], [0.3, 0.3]] as [number, number][] };
    const anchor = { x: 0.1, y: 0.1, w: 0.2, h: 0.2 };
    const tr = trackFromBoxes(sh, [0, 1, 2].map((k) => ({ t: 10 + k, x: 0.1 + 0.1 * k, y: 0.1, w: 0.2, h: 0.2 })), (s) => (s - 10) * 2, anchor);
    expect(trackFromBoxes(sh, [{ t: 10, x: 0, y: 0, w: 0.4, h: 0.4 }], (s) => s, anchor, { scale: true })[0][3]).toBeCloseTo(2, 5);
    expect(tr.map((p) => p[0])).toEqual([0, 2, 4]); // source time → clip time (half speed)
    expect(tr[1][1]).toBeCloseTo(0.1, 5);
    expect(tr[1][3]).toBeCloseTo(1, 5);
  });
});

describe('keyframed mattes', () => {
  const sq = (x: number): [number, number][] => [[x, 0.2], [x + 0.2, 0.2], [x + 0.2, 0.4], [x, 0.4]];
  it('points move in straight lines between keyframes and hold at the ends', async () => {
    const { keysAt, shapeAt } = await import('../src/shared/matte');
    const keys = [{ t: 1, pts: sq(0.1) }, { t: 3, pts: sq(0.5) }];
    expect(keysAt(keys, 2)[0][0]).toBeCloseTo(0.3);
    expect(keysAt(keys, 0)[0][0]).toBeCloseTo(0.1);
    expect(keysAt(keys, 9)[0][0]).toBeCloseTo(0.5);
    expect(shapeAt({ kind: 'poly', mode: 'keep', pts: sq(0.1), keys }, 2.5).pts[1][0]).toBeCloseTo(0.6);
  });
  it('editing an animated shape keys it at the playhead; the ◆ button adds and removes keys', async () => {
    const { setShapeAt, toggleShapeKey, keysAt } = await import('../src/shared/matte');
    let sh: any = { kind: 'poly', mode: 'keep', pts: sq(0.1) };
    expect(setShapeAt(sh, 1, sq(0.3)).keys).toBeUndefined(); // not animated: just moves
    sh = toggleShapeKey(sh, 0);
    expect(sh.keys).toHaveLength(1);
    sh = setShapeAt(sh, 2, sq(0.5));
    expect(sh.keys.map((k: any) => k.t)).toEqual([0, 2]);
    expect(keysAt(sh.keys, 1)[0][0]).toBeCloseTo(0.3);
    sh = setShapeAt(sh, 2.01, sq(0.6)); // same frame: replaces
    expect(sh.keys).toHaveLength(2);
    sh = toggleShapeKey(toggleShapeKey(sh, 2), 0);
    expect(sh.keys).toBeUndefined();
    expect(sh.pts[0][0]).toBeCloseTo(0.1);
  });
  it('dragging a tracked shape stores points without the track offset', async () => {
    const { shapeAt, untrack } = await import('../src/shared/matte');
    const sh: any = { kind: 'poly', mode: 'keep', pts: sq(0.1), track: [[0, 0.1, 0, 1.5], [1, 0.1, 0, 1.5]] };
    const shown = shapeAt(sh, 0.5).pts;
    const own = untrack(sh, 0.5, shown);
    own.forEach((p, i) => { expect(p[0]).toBeCloseTo(sh.pts[i][0]); expect(p[1]).toBeCloseTo(sh.pts[i][1]); });
  });
  it('trimming the start keeps matte keyframes on the same frames', async () => {
    const { addClips, emptyEdl, trimClip } = await import('../src/shared/edl');
    const e = addClips(emptyEdl(), [{ id: 'a', lane: 'V1', start: 0, duration: 4, src: '/media/a.mp4', in: 0, matte: { feather: 0, shapes: [{ kind: 'poly', mode: 'keep', pts: sq(0.1), keys: [{ t: 1, pts: sq(0.1) }, { t: 3, pts: sq(0.5) }] }] } }]);
    const c = trimClip(e, 'a', 'left', 0.5).clips[0];
    expect(c.matte!.shapes[0].keys!.map((k) => k.t)).toEqual([0.5, 2.5]);
  });
});

describe('scanline rasteriser', () => {
  it('matches the per-pixel inside test', async () => {
    const { rasterMatte, inside } = await import('../src/shared/matte');
    const m: any = { feather: 0, shapes: [
      { kind: 'ellipse', mode: 'keep', pts: [[0.1, 0.1], [0.7, 0.8]] },
      { kind: 'poly', mode: 'keep', pts: [[0.5, 0.2], [0.95, 0.3], [0.7, 0.9], [0.6, 0.5]] },
      { kind: 'rect', mode: 'remove', pts: [[0.3, 0.3], [0.4, 0.6]] },
      { kind: 'poly', mode: 'protect', pts: [[0.2, 0.7], [0.3, 0.95], [0.1, 0.9]] },
    ] };
    const crop = { l: 0.05, t: 0.1, r: 0.1, b: 0 };
    const w = 97, h = 61;
    const { keep, protect } = rasterMatte(m, crop, w, h);
    let off = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let k = 0, p = 0;
      for (const sy of [0.25, 0.75]) for (const sx of [0.25, 0.75]) {
        const u = crop.l + ((x + sx) / w) * 0.85, v = crop.t + ((y + sy) / h) * 0.9;
        const ins = (s: any) => inside(s, u, v);
        if (m.shapes.filter((s: any) => s.mode === 'keep').some(ins) && !m.shapes.filter((s: any) => s.mode === 'remove').some(ins)) k++;
        if (m.shapes.filter((s: any) => s.mode === 'protect').some(ins)) p++;
      }
      if (keep[y * w + x] !== Math.round((k / 4) * 255) || protect[y * w + x] !== Math.round((p / 4) * 255)) off++;
    }
    expect(off).toBeLessThanOrEqual(2); // only exact-boundary samples may differ
  });
});
