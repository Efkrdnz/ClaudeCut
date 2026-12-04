import { describe, expect, it } from 'vitest';
import { curveAt, curveExpr, easeExpr, easeP, laneLayersAt, layerWindow, sideLook, TRANS_STYLES, transOf } from '../src/shared/transitions';
import { emptyEdl, normaliseEdl, type Clip, type Edl } from '../src/shared/edl';
import { TransDefSchema } from '../src/shared/fx';

/** Evaluate an ffmpeg expression (the subset we generate) in JS. */
function ev(expr: string, vars: Record<string, number>) {
  const fn = new Function(
    'if_', 'lte', 'clip', 'max', ...Object.keys(vars),
    `return ${expr.replace(/\bif\(/g, 'if_(')};`,
  );
  return fn((a: number, b: number, c: number) => (a ? b : c), (a: number, b: number) => (a <= b ? 1 : 0), (x: number, a: number, b: number) => Math.max(a, Math.min(b, x)), Math.max, ...Object.values(vars));
}

describe('custom transition curves', () => {
  const k: [number, number][] = [
    [0, -1],
    [0.6, 0],
    [0.75, -0.05],
    [1, 0],
  ];
  it('interpolates between points and holds at the ends', () => {
    expect(curveAt(k, 0)).toBe(-1);
    expect(curveAt(k, 0.3)).toBeCloseTo(-0.5);
    expect(curveAt([[0.2, 5], [0.4, 7]], 0.1)).toBe(5);
    expect(curveAt([[0.2, 5], [0.4, 7]], 0.9)).toBe(7);
  });
  it('the export expression gives the same values as the preview', () => {
    for (const ease of ['linear', 'smooth', 'in', 'out'] as const)
      for (let t = -0.1; t <= 1.1; t += 0.05) {
        const want = curveAt(k, easeP(t, ease));
        const got = ev(curveExpr(k, easeExpr('T', ease)), { T: t });
        expect(got).toBeCloseTo(want, 3);
      }
  });
  it('every built-in style is a valid definition', () => {
    for (const s of TRANS_STYLES) expect(TransDefSchema.safeParse(s.def).success).toBe(true);
  });
});

describe('custom transitions on the timeline', () => {
  const edl = (def: unknown): Edl =>
    normaliseEdl({
      ...emptyEdl(),
      clips: [
        { id: 'a', lane: 'V1', start: 0, duration: 4, src: '/media/a.mp4', in: 0 },
        { id: 'b', lane: 'V1', start: 4, duration: 4, src: '/media/b.mp4', in: 0, transIn: { type: 'custom', duration: 1, def } },
      ] as Clip[],
    });
  it('overlapping styles extend both clips; the look follows the curves', () => {
    const whip = TRANS_STYLES.find((s) => s.id === 'whip-left')!.def;
    const e = edl(whip);
    expect(layerWindow(e, e.clips[1]).pre).toBe(0.5);
    const { layers } = laneLayersAt(e, 'V1', 4);
    expect(layers).toHaveLength(2);
    const inc = layers.find((l) => l.c.id === 'b')!;
    const out = layers.find((l) => l.c.id === 'a')!;
    expect(inc.look!.dx).toBeCloseTo(0.5, 2); // halfway in from the right
    expect(out.lookOut!.dx).toBeCloseTo(-0.5, 2);
    expect(inc.look!.blur).toBe(1);
  });
  it('a hard-cut style flashes over the cut and only shows one clip at a time', () => {
    const fl = TRANS_STYLES.find((s) => s.id === 'camera-flash')!.def;
    const e = edl(fl);
    expect(layerWindow(e, e.clips[1]).pre).toBe(0);
    const at = laneLayersAt(e, 'V1', 3.99);
    expect(at.layers.map((l) => l.c.id)).toEqual(['a']);
    expect(at.dips[0].alpha).toBeGreaterThan(0.9);
    const after = laneLayersAt(e, 'V1', 4.2);
    expect(after.layers.map((l) => l.c.id)).toEqual(['b']);
    expect(after.layers[0].look!.scale).toBeGreaterThan(1); // settles from 1.08
  });
  it('a custom type without its definition plays as a dissolve', () => {
    const e = edl(undefined);
    expect(transOf(e, e.clips[1])!.type).toBe('dissolve');
  });
  it('side looks clamp opacity and blur', () => {
    const def = TransDefSchema.parse({ name: 'x', in: { alpha: [[0, -2], [1, 3]] } });
    expect(sideLook(def, def.in, 0).alpha).toBe(0);
    expect(sideLook(def, def.in, 1).alpha).toBe(1);
  });
});

describe('glitch / RGB split', () => {
  it('the export formula shifts the same strips by the same amount as the preview', async () => {
    const { glitchShift, glitchShiftExpr, GLITCH_BANDS } = await import('../src/shared/transitions');
    const W = 1280;
    const H = 720;
    const expr = glitchShiftExpr('A', 'K', 'W', 'B');
    const fn = new Function('A', 'K', 'W', 'H', 'B', 'sin', 'floor', 'lt', `return ${expr};`);
    let moved = 0;
    for (const a of [0.2, 0.6, 1])
      for (let k = 0; k < 16; k++)
        for (let b = 0; b < GLITCH_BANDS; b++) {
          const want = glitchShift(a, k, b) * W;
          const got = fn(a, k, W, H, b, Math.sin, Math.floor, (x: number, z: number) => (x < z ? 1 : 0));
          expect(got).toBeCloseTo(want, 6);
          if (want) moved++;
        }
    expect(moved).toBeGreaterThan(100); // it does glitch
  });
  it('more glitch moves more strips', async () => {
    const { glitchShift, GLITCH_BANDS } = await import('../src/shared/transitions');
    const count = (a: number) => Array.from({ length: 50 }, (_, k) => Array.from({ length: GLITCH_BANDS }, (_, b) => (glitchShift(a, k, b) ? 1 : 0) as number).reduce((x, y) => x + y, 0)).reduce((x, y) => x + y, 0);
    expect(count(0)).toBe(0);
    expect(count(1)).toBeGreaterThan(count(0.2) * 1.8);
  });
});

describe('more transitions and effects', () => {
  it('every new style is a valid, seamless definition', async () => {
    const { TRANS_STYLES } = await import('../src/shared/transitions');
    const { sanitizeTransDef } = await import('../src/shared/presets');
    expect(TRANS_STYLES.length).toBeGreaterThanOrEqual(22);
    for (const s of TRANS_STYLES) {
      const clean = sanitizeTransDef(s.def);
      // the incoming clip ends at its normal look; iris ends fully open
      if (clean.in.iris) expect(clean.in.iris[clean.in.iris.length - 1][1]).toBeGreaterThanOrEqual(1);
    }
  });
  it('iris opens a circle from the centre', async () => {
    const { sideLook, TRANS_STYLES } = await import('../src/shared/transitions');
    const def = TRANS_STYLES.find((s) => s.id === 'iris-open')!.def;
    expect(sideLook(def, def.in, 0).iris).toBe(0);
    expect(sideLook(def, def.in, 0.5).iris).toBeCloseTo(0.5);
    expect(sideLook(def, def.in, 1).iris).toBe(1);
  });
  it('the AI effect action makes effect clips, and scope all covers the whole video once', async () => {
    const { buildFxClips } = await import('../src/shared/fxbuild');
    const plan = { understood: '', trigger: { kind: 'times' as const }, target_object: '', needs_region: false, region_prompt: '', notes: [], actions: [{ type: 'effect' as const, effect: 'glitch' as const, duration: 0.2 }, { type: 'effect' as const, effect: 'vhs' as const, scope: 'all' as const }] };
    const b = buildFxClips(plan, [1, 2, 3], { region: null, duration: 10, icon: () => null, sfxUrl: () => '', sfxNames: [] });
    expect(b.clips.filter((c) => c.fx?.type === 'vfx' && c.fx.kind === 'glitch').map((c) => c.start)).toEqual([1, 2, 3]);
    const vhs = b.clips.filter((c) => c.fx?.type === 'vfx' && c.fx.kind === 'vhs');
    expect(vhs).toHaveLength(1);
    expect([vhs[0].start, vhs[0].duration]).toEqual([0, 10]);
  });
});
