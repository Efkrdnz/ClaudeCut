import { describe, expect, it } from 'vitest';
import { sanitizeMg } from '../src/shared/mgSanitize';
import { buildFxClips, type EditPlan } from '../src/shared/fxbuild';
import { MG_TEMPLATES } from '../src/shared/mgTemplates';
import { MgSchema } from '../src/shared/mg';

describe('sanitizeMg', () => {
  it('keeps a good graphic as it is', () => {
    for (const t of MG_TEMPLATES) expect(sanitizeMg(t.mg).layers.length).toBe(t.mg.layers.length);
  });
  it('fixes what Claude gets wrong', () => {
    const mg = sanitizeMg({
      params: { 'main title!': 'GG', accent: '#f00' },
      layers: [
        { id: 'a', type: 'text', text: '{{maintitle}}', font: 'bangers', size: 5, x: 9, in: { type: 'explode' }, out: { type: 'fade', dur: 99 } },
        { id: 'a', type: 'rect', w: 0.3, h: 0.1, fill: '#000', loop: { type: 'pulse' } },
        { id: 'img', type: 'image', src: 'http://x/y.png' },
        { type: 'text', text: 'x', font: 'Comic Sans' },
        'junk',
      ],
    });
    expect(() => MgSchema.parse(mg)).not.toThrow();
    expect(mg.params).toEqual({ maintitle: 'GG', accent: '#f00' });
    expect(mg.layers.map((l) => l.type)).toEqual(['text', 'rect', 'text']);
    const [t, r, u] = mg.layers;
    expect(t.font).toBe('Bangers');
    expect(t.size).toBe(2);
    expect(t.x).toBe(3);
    expect(t.in).toBeUndefined();
    expect(t.out?.dur).toBe(5);
    expect(r.id).not.toBe('a');
    expect(r.loop).toEqual({ type: 'pulse', speed: 1, amount: 0.05 });
    expect(u.font).toBe('Inter ExtraBold');
    expect(new Set(mg.layers.map((l) => l.id)).size).toBe(3);
  });
});

describe('graphic action', () => {
  const t = MG_TEMPLATES.find((x) => x.id === 'lower-third')!;
  const plan = (a: object): EditPlan => ({ understood: '', trigger: { kind: 'times' }, actions: [{ type: 'graphic', ...a }], notes: [] }) as unknown as EditPlan;
  const ctx = { region: null, duration: 30, icon: () => null, sfxUrl: (n: string) => n, sfxNames: [] };
  it('puts the graphic on G1 at each moment with its settings filled in', () => {
    const r = buildFxClips(plan({ mg: t.mg, mg_duration: 5, settings: { name: 'EFE' } }), [2, 10], ctx);
    expect(r.clips.map((c) => [c.lane, c.start, c.duration])).toEqual([
      ['G1', 2, 5],
      ['G1', 10, 5],
    ]);
    expect(r.clips[0].mg!.params!.name).toBe('EFE');
    expect(r.clips[0].mg!.params!.accent).toBe(t.mg.params!.accent);
    expect(r.clips[0].mg).not.toBe(r.clips[1].mg);
  });
  it('says so when the graphic could not be made', () => {
    const r = buildFxClips(plan({ design: 'x' }), [1], ctx);
    expect(r.clips).toHaveLength(0);
    expect(r.warnings[0]).toMatch(/could not be made/);
  });
});
