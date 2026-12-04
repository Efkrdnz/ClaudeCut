import { describe, expect, it } from 'vitest';
import { leakChannelExpr, leakFrame, LEAK_H, LEAK_W, VFX_ANIM_IDS, vfxEnv, vfxEnvExpr } from '../src/shared/vfx';

const run = (expr: string, vars: Record<string, number>) =>
  new Function('clip', 'min', 'max', 'exp', 'floor', 'sin', 'pow', 'lt', 'if_', ...Object.keys(vars), `return ${expr.replace(/\bif\(/g, 'if_(')};`)(
    (x: number, a: number, b: number) => Math.max(a, Math.min(b, x)),
    Math.min,
    Math.max,
    Math.exp,
    Math.floor,
    Math.sin,
    Math.pow,
    (a: number, b: number) => (a < b ? 1 : 0),
    (a: number, b: number, c: number) => (a ? b : c),
    ...Object.values(vars),
  );

describe('effect animation', () => {
  it.each(VFX_ANIM_IDS)('%s: the export expression follows the same curve as the preview', (anim) => {
    for (let r = 0; r <= 3; r += 0.037) expect(run(vfxEnvExpr(anim, 'R', 3, 2.5), { R: r })).toBeCloseTo(vfxEnv(anim, r, 3, 2.5), 6);
  });
  it('shapes: build goes 0→1, fade 1→0, pulse hits on the beat', () => {
    expect(vfxEnv('build', 0, 2)).toBe(0);
    expect(vfxEnv('build', 2, 2)).toBe(1);
    expect(vfxEnv('fade', 0, 2)).toBe(1);
    expect(vfxEnv('pulse', 0.5, 4, 2)).toBeCloseTo(1); // a beat every 0.5 s
    expect(vfxEnv('pulse', 0.7, 4, 2)).toBeLessThan(0.2);
  });
});

describe('light leaks', () => {
  it('the export draws the same glows as the preview', () => {
    const px = new Uint8ClampedArray(LEAK_W * LEAK_H * 4);
    for (const t of [0, 1.3, 4.2]) {
      leakFrame('warm', t, 0.8, px);
      for (const [x, y] of [
        [5, 5],
        [80, 45],
        [150, 80],
        [30, 70],
      ]) {
        const j = (y * LEAK_W + x) * 4;
        for (const ch of [0, 1, 2] as const) {
          const v = run(leakChannelExpr('warm', ch, '0.8', 'T'), { T: t, X: x, Y: y, W: LEAK_W, H: LEAK_H });
          expect(Math.abs(Math.min(255, v) - px[j + ch])).toBeLessThanOrEqual(1);
        }
      }
    }
  });
});

describe('film burn', () => {
  it('the export draws the same blooms as the preview', async () => {
    const { burnChannelExpr, burnFrame } = await import('../src/shared/vfx');
    const px = new Uint8ClampedArray(LEAK_W * LEAK_H * 4);
    for (const t of [0.1, 0.45, 0.8]) {
      burnFrame(t, 0.9, 0.9, px);
      for (const [x, y] of [
        [10, 30],
        [80, 45],
        [150, 70],
        [60, 5],
      ]) {
        const j = (y * LEAK_W + x) * 4;
        for (const ch of [0, 1, 2] as const) {
          const v = run(burnChannelExpr(ch, '0.9', 'T', 0.9), { T: t, X: x, Y: y, W: LEAK_W, H: LEAK_H });
          expect(Math.abs(Math.min(255, v) - px[j + ch])).toBeLessThanOrEqual(1);
        }
      }
    }
  });
});

describe('overlays', () => {
  it('a short overlay repeats to cover the whole video, with its blend mode', async () => {
    const { buildFxClips } = await import('../src/shared/fxbuild');
    const plan = { understood: '', trigger: { kind: 'playhead' as const }, target_object: '', needs_region: false, region_prompt: '', notes: [], actions: [{ type: 'overlay' as const, asset: 'Flare', src: '/media/f.mp4', src_duration: 3, scope: 'all' as const, opacity: 0.5 }] };
    const b = buildFxClips(plan, [0], { region: null, duration: 10, icon: () => null, sfxUrl: () => '', sfxNames: [] });
    expect(b.clips.map((c) => [c.lane, c.start, c.duration])).toEqual([
      ['O1', 0, 3],
      ['O1', 3, 3],
      ['O1', 6, 3],
      ['O1', 9, 1],
    ]);
    expect(b.clips[0].blend).toBe('screen');
    expect(b.clips[0].tf?.opacity).toBe(0.5);
  });
});

describe('overlay tracks', () => {
  it('puts each overlay on the first free track', async () => {
    const { emptyEdl, freeOverlayLane } = await import('../src/shared/edl');
    const e = { ...emptyEdl(), clips: [{ id: 'a', lane: 'O1', start: 0, duration: 5, src: '/media/a.mp4' }, { id: 'b', lane: 'O2', start: 2, duration: 2, src: '/media/b.mp4' }] } as any;
    expect(freeOverlayLane(e, 1, 3)).toBe('O3');
    expect(freeOverlayLane(e, 4.5, 2)).toBe('O2');
    expect(freeOverlayLane(e, 6, 1)).toBe('O1');
  });
  it('a second overlay action goes on the next track', async () => {
    const { buildFxClips } = await import('../src/shared/fxbuild');
    const ov = (src: string) => ({ type: 'overlay' as const, src, src_duration: 0, scope: 'all' as const });
    const plan = { understood: '', trigger: { kind: 'playhead' as const }, target_object: '', needs_region: false, region_prompt: '', notes: [], actions: [ov('/media/a.png'), ov('/media/b.png')] };
    const b = buildFxClips(plan, [0], { region: null, duration: 5, icon: () => null, sfxUrl: () => '', sfxNames: [] });
    expect(b.clips.map((c) => c.lane)).toEqual(['O1', 'O2']);
  });
});

describe('green screen', () => {
  it('detects which spill to remove from the key colour', async () => {
    const { spillType } = await import('../src/shared/edl');
    expect(spillType('#00ff00')).toBe('green');
    expect(spillType('#2a9a3c')).toBe('green');
    expect(spillType('#0047bb')).toBe('blue');
    expect(spillType('#ff00ff')).toBe(null);
  });
});
