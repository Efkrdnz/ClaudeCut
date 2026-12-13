import { describe, expect, it } from 'vitest';
import path from 'node:path';
import { createCanvas, GlobalFonts } from '@napi-rs/canvas';
import { animState, drawMg, ease, layerOn, layerText, mgParams, mgSettled, MG_EASES, MG_FONT_FILES, MgSchema, resolveLayout, type MgCtx } from '../src/shared/mg';
import { MG_TEMPLATES } from '../src/shared/mgTemplates';

for (const [fam, f] of Object.entries(MG_FONT_FILES)) GlobalFonts.registerFromPath(path.join(__dirname, '../resources/fonts', f), fam);
const L = (o: object) => MgSchema.parse({ layers: [{ id: 'a', type: 'rect', x: 0.5, y: 0.5, ...o }] }).layers[0];

describe('motion graphics engine', () => {
  it('every ease starts at 0 and ends at 1', () => {
    for (const e of MG_EASES) {
      expect(ease(e, 0)).toBeCloseTo(0, 6);
      expect(ease(e, 1)).toBeCloseTo(1, 6);
    }
    expect(ease('back', 0.7)).toBeGreaterThan(1); // overshoots
  });
  it('slides arrive moving their way and leave continuing it', () => {
    const a = { type: 'slide-up' as const, dur: 0.5, delay: 0, by: 'whole' as const, stagger: 0, dist: 0.1 };
    expect(animState(a, 0, 1).dy).toBeCloseTo(0.1); // starts below
    expect(animState(a, 1, 1).dy).toBeCloseTo(0);
    expect(animState(a, 0, -1).dy).toBeCloseTo(-0.1); // leaves upwards
  });
  it('layers appear in their window (start/end/dur)', () => {
    expect(layerOn(L({ start: 1 }), 0.5, 4)).toBe(false);
    expect(layerOn(L({ end: 1 }), 3.5, 4)).toBe(false);
    expect(layerOn(L({ start: 1, dur: 0.5 }), 1.6, 4)).toBe(false);
    expect(layerOn(L({ start: 1, dur: 0.5 }), 1.4, 4)).toBe(true);
  });
  it('counters count to their setting, settings fill text', () => {
    const l = L({ type: 'text', text: '{{label}} {n}', upper: true, count: { from: 0, to: 5, dur: 1, param: 'k' } });
    expect(layerText(l, 0, { label: 'kills', k: '40' })).toBe('KILLS 0');
    expect(layerText(l, 2, { label: 'kills', k: '40' })).toBe('KILLS 40');
    expect(layerText(l, 2, { label: 'kills', k: 'x' })).toBe('KILLS 5'); // not a number → its own target
    const mg = MgSchema.parse({ params: { a: 'Hi', c: '#fff' }, layers: [{ id: 't', type: 'text', x: 0, y: 0, text: '{{a}}', fill: '{{c}}' }] });
    expect(mgParams(mg)).toEqual([{ key: 'a', value: 'Hi', color: false }, { key: 'c', value: '#fff', color: true }]);
  });
  it('rows sit side by side, wraps size around them, pins centre on a layer', () => {
    const g = { save() {}, restore() {}, font: '', measureText: (s: string) => ({ width: s.length * 10 }) } as unknown as MgCtx;
    const mg = MgSchema.parse({
      layers: [
        { id: 'bg', type: 'rect', x: 0, y: 0.5, wrap: ['dot', 'txt'], pad: 0.01 },
        { id: 'dot', type: 'ellipse', x: 0.5, y: 0.5, w: 0.02, h: 0.02, row: 'r' },
        { id: 'txt', type: 'text', x: 0, y: 0.5, text: 'ABCD', row: 'r', gap: 0.01 },
        { id: 'pin', type: 'rect', x: 0, y: 0.5, w: 0.01, pin: 'dot' },
      ],
    });
    const [bg, dot, txt, pin] = resolveLayout(g, mg, 1000, 1000);
    // row: 20 (dot) + 10 (gap) + 40 (text) = 70 px, centred on 500 → starts at 465
    expect(dot.x * 1000).toBeCloseTo(465);
    expect(txt.x * 1000).toBeCloseTo(495);
    expect(bg.x * 1000).toBeCloseTo(455);
    expect(bg.w * 1000).toBeCloseTo(90);
    expect(pin.x * 1000).toBeCloseTo(475);
  });
  it('every template parses, settles before it ends, and draws (Skia)', () => {
    expect(MG_TEMPLATES.length).toBeGreaterThanOrEqual(10);
    const cv = createCanvas(320, 180);
    const g = cv.getContext('2d') as unknown as MgCtx;
    for (const t of MG_TEMPLATES) {
      expect(mgSettled(t.mg)).toBeLessThan(t.duration);
      for (const at of [0, mgSettled(t.mg), t.duration - 0.05]) drawMg(g, t.mg, at, t.duration, 320, 180);
    }
  });
  it('the lower third paints its accent bar where it says', () => {
    const t = MG_TEMPLATES.find((x) => x.id === 'lower-third')!;
    const cv = createCanvas(1280, 720);
    const g = cv.getContext('2d');
    drawMg(g as unknown as MgCtx, t.mg, 2, t.duration, 1280, 720);
    const px = g.getImageData(Math.round(0.05 * 1280 + 4), Math.round(0.8 * 720), 1, 1).data;
    expect([...px]).toEqual([255, 184, 0, 255]);
    // before it starts (t=0) nothing is drawn yet there
    g.clearRect(0, 0, 1280, 720);
    drawMg(g as unknown as MgCtx, t.mg, 0, t.duration, 1280, 720);
    expect(g.getImageData(Math.round(0.05 * 1280 + 4), Math.round(0.75 * 720), 1, 1).data[3]).toBe(0);
  });
});
