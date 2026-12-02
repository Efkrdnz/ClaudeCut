import { describe, expect, it } from 'vitest';
import { emptyEdl, rampFor, rampInt, rampInverse, rampInverseExpr, RAMP_PRESETS, setRamp, splitAt, srcAt, srcSpan, tlAt, trimClip, type Clip, type Edl, type Ramp } from '../src/shared/edl';

const ev = (expr: string, x: number) =>
  new Function('if_', 'lte', 'sqrt', 'max', 'X', `return ${expr.replace(/\bif\(/g, 'if_(')};`)((a: number, b: number, c: number) => (a ? b : c), (a: number, b: number) => (a <= b ? 1 : 0), Math.sqrt, Math.max, x);

const r: Ramp = [
  [0.5, 0.3],
  [1.5, 2],
  [2.5, 2],
  [3, 0.5],
];

describe('speed ramps', () => {
  it('integrates speed exactly', () => {
    // numeric check
    let acc = 0;
    const dt = 1e-4;
    for (let t = 0; t < 3.5; t += dt) acc += ((rampInt(r, t + dt) - rampInt(r, t)) / dt) * dt;
    expect(rampInt(r, 3.5)).toBeCloseTo(acc, 6);
    expect(rampInt(r, 0.5)).toBeCloseTo(0.15); // held at 0.3 before the first point
    expect(rampInt(r, 1.5)).toBeCloseTo(0.15 + (0.3 + 2) / 2);
  });
  it('inverts: source time → clip time (and the export expression agrees)', () => {
    for (const t of [-0.4, 0, 0.3, 0.9, 1.7, 2.6, 2.9, 3.4]) {
      const s = rampInt(r, t);
      expect(rampInverse(r, s)).toBeCloseTo(t, 6);
      expect(ev(rampInverseExpr(r, 'X'), s)).toBeCloseTo(t, 6);
    }
  });
  it('a shape keeps the same footage and sets the length', () => {
    const { ramp, duration } = rampFor([[0, 0.25], [1, 1]], 3);
    expect(rampInt(ramp, duration)).toBeCloseTo(3, 6);
    expect(duration).toBeCloseTo(3 / 0.625, 3);
  });
  it('every preset is valid', () => {
    for (const p of RAMP_PRESETS) {
      const { ramp, duration } = rampFor(p.shape, 4);
      expect(rampInt(ramp, duration)).toBeCloseTo(4, 2);
    }
  });
});

const edl = (c: Partial<Clip>): Edl => ({ ...emptyEdl(), clips: [{ id: 'a', lane: 'V1', start: 2, duration: 4, src: '/media/x.mp4', in: 10, ...c } as Clip] });

describe('ramped clips on the timeline', () => {
  it('setRamp keeps the footage, changes the length and ripples', () => {
    const e0: Edl = { ...edl({}), clips: [...edl({}).clips, { id: 'b', lane: 'V1', start: 6, duration: 2, src: '/media/y.mp4', in: 0 } as Clip] };
    const e = setRamp(e0, 'a', RAMP_PRESETS.find((p) => p.id === 'slow-up')!.shape);
    const a = e.clips.find((c) => c.id === 'a')!;
    expect(srcSpan(a)).toBeCloseTo(4, 2);
    expect(a.duration).toBeGreaterThan(4);
    expect(e.clips.find((c) => c.id === 'b')!.start).toBeCloseTo(2 + a.duration, 2);
    expect(tlAt(a, srcAt(a, 3.3))).toBeCloseTo(3.3, 5);
  });
  it('splitting keeps the footage continuous', () => {
    const e = setRamp(edl({}), 'a', [[0, 0.3], [1, 2]]);
    const a = e.clips[0];
    const cut = a.start + a.duration * 0.4;
    const s = splitAt(e, cut);
    const [l, rr] = [...s.clips].sort((x, y) => x.start - y.start);
    expect(rr.in).toBeCloseTo(srcAt(a, cut), 2);
    for (const t of [cut + 0.1, cut + 1, a.start + a.duration - 0.01]) expect(srcAt(rr, t)).toBeCloseTo(srcAt(a, t), 2);
    expect(srcAt(l, cut - 0.1)).toBeCloseTo(srcAt(a, cut - 0.1), 5);
  });
  it('trimming the left edge keeps the rest in place', () => {
    const e = setRamp(edl({}), 'a', [[0, 0.3], [1, 2]]);
    const a = e.clips[0];
    const t = trimClip(e, 'a', 'left', a.start + 1);
    const b = t.clips[0];
    for (const x of [a.start + 1.2, a.start + 3]) expect(srcAt(b, x)).toBeCloseTo(srcAt(a, x), 2);
  });
});

describe('AI speed actions', () => {
  it('slow-mo around a moment cuts out just that stretch (with its sound) and ramps it', async () => {
    const { applySpeed } = await import('../src/shared/fxbuild');
    const e: Edl = {
      ...emptyEdl(),
      clips: [
        { id: 'v', lane: 'V1', start: 0, duration: 10, src: '/media/g.mp4', in: 0, linkId: 'L' } as Clip,
        { id: 'a', lane: 'A1', start: 0, duration: 10, src: '/media/g.mp4', in: 0, linkId: 'L' } as Clip,
      ],
    };
    const plan = { understood: '', trigger: { kind: 'times' as const }, target_object: '', needs_region: false, region_prompt: '', notes: [], actions: [{ type: 'speed' as const, ramp: [[0, 0.25], [1, 1]] as [number, number][], offset: -0.5, duration: 2, smooth: true }] };
    const r = applySpeed(e, plan, [4], []);
    const vids = r.edl.clips.filter((c) => c.lane === 'V1').sort((x, y) => x.start - y.start);
    const auds = r.edl.clips.filter((c) => c.lane === 'A1').sort((x, y) => x.start - y.start);
    expect(vids).toHaveLength(3);
    expect(auds).toHaveLength(3);
    const mid = vids[1];
    expect(mid.start).toBeCloseTo(3.5);
    expect(srcSpan(mid)).toBeCloseTo(2, 2); // same 2 s of footage …
    expect(mid.duration).toBeCloseTo(2 / 0.625, 2); // … now longer
    expect(auds[1].ramp).toEqual(mid.ramp);
    expect(vids[2].start).toBeCloseTo(mid.start + mid.duration, 3); // the rest moved along
    expect(vids[2].in).toBeCloseTo(5.5, 3);
    expect(r.smooth).toEqual([mid.id]);
  });
  it('a scope changes whole clips', async () => {
    const { applySpeed } = await import('../src/shared/fxbuild');
    const e = edl({});
    const plan = { understood: '', trigger: { kind: 'playhead' as const }, target_object: '', needs_region: false, region_prompt: '', notes: [], actions: [{ type: 'speed' as const, speed: 0.5, scope: 'all' as const }] };
    const r = applySpeed(e, plan, [3], []);
    expect(r.edl.clips[0].duration).toBeCloseTo(8);
  });
});
