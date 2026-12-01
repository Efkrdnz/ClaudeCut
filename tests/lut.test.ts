import { describe, expect, it } from 'vitest';
import { applyHsl, bake3d, cube3d, parseCube, sampleCube, wheelRgb, wheelsFn } from '../src/shared/lut';
import { curvesLut } from '../src/shared/color';

const identityCube = (n: number) => {
  const lines = ['TITLE "id"', `LUT_3D_SIZE ${n}`];
  for (let b = 0; b < n; b++) for (let g = 0; g < n; g++) for (let r = 0; r < n; r++) lines.push(`${r / (n - 1)} ${g / (n - 1)} ${b / (n - 1)}`);
  return lines.join('\n');
};

describe('LUTs', () => {
  it('parses 3D and 1D .cube files and looks colours up', () => {
    const l = parseCube(identityCube(5));
    expect([l.kind, l.size, l.title]).toEqual(['3d', 5, 'id']);
    sampleCube(l, [0.3, 0.6, 0.9]).forEach((v, i) => expect(v).toBeCloseTo([0.3, 0.6, 0.9][i], 5));
    const inv = parseCube('LUT_1D_SIZE 2\n1 1 1\n0 0 0\n');
    sampleCube(inv, [0.25, 0.5, 1]).forEach((v, i) => expect(v).toBeCloseTo([0.75, 0.5, 0][i], 5));
    expect(() => parseCube('hello')).toThrow(/Not a .cube/);
    expect(() => parseCube('LUT_3D_SIZE 3\n0 0 0\n')).toThrow(/incomplete/);
  });
  it('bakes HSL + LUT with intensity into one table', () => {
    const inv = parseCube('LUT_1D_SIZE 2\n1 1 1\n0 0 0\n');
    const t = bake3d({ lut: inv, intensity: 0.5 }, 3);
    // centre texel (0.5) stays, corners move halfway
    expect(t[(1 + 3 + 9) * 3]).toBeCloseTo(0.5);
    expect(t[0]).toBeCloseTo(0.5);
    expect(cube3d(bake3d({}, 2), 2).split('\n')[1]).toBe('0.00000 0.00000 0.00000');
  });
});

describe('HSL', () => {
  it('only touches the chosen colours; greys stay grey', () => {
    expect(applyHsl({ red: { h: 0, s: -1, l: 0 } }, [0.5, 0.5, 0.5])).toEqual([0.5, 0.5, 0.5]);
    const desat = applyHsl({ red: { h: 0, s: -1, l: 0 } }, [0.9, 0.1, 0.1]);
    expect(Math.abs(desat[0] - desat[1])).toBeLessThan(0.02);
    const blue = applyHsl({ red: { h: 0, s: -1, l: 0 } }, [0.1, 0.1, 0.9]);
    expect(blue[2]).toBeCloseTo(0.9, 2); // blue untouched
    const shifted = applyHsl({ green: { h: 1, s: 0, l: 0 } }, [0.1, 0.8, 0.1]);
    expect(shifted[2]).toBeGreaterThan(0.2); // green pushed towards aqua
  });
});

describe('colour wheels', () => {
  it('neutral is identity; a red-ish lift raises red shadows only a little at white', () => {
    expect(wheelsFn({}, 0)(0.4)).toBe(0.4);
    const w = { lift: { x: 0, y: -1, l: 0 } }; // top of the wheel = red
    expect(wheelRgb(w.lift)[0]).toBeCloseTo(1);
    expect(wheelsFn(w, 0)(0)).toBeGreaterThan(0.2);
    expect(wheelsFn(w, 0)(1)).toBeCloseTo(1);
    expect(wheelsFn(w, 1)(0)).toBe(0); // green shadows pulled (clamped at 0)
    const tone = curvesLut({}, { gain: { x: 0, y: 0, l: 0.5 } });
    expect(tone.r[128]).toBeGreaterThan(128 / 255);
  });
});
