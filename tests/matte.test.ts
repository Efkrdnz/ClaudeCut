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
