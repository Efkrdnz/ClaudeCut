import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { fill, promptParts } from '../src/server/ai/claude';
import { layersContext, planContext, transcriptContext } from '../src/server/commands/context';
import { emptyEdl, type Clip } from '../src/shared/edl';

describe('prompt parts', () => {
  it('splits at the context marker and fills both halves', () => {
    const p = promptParts('Rules {{A}}\n<!-- context: x -->\nNow {{B}}', { A: 'one', B: '$& two' });
    expect(p.system).toBe('Rules one');
    expect(p.prompt).toBe('Now $& two'); // values are not read as replacement patterns
  });
  it('sends a file without a marker whole as the message', () => {
    expect(promptParts('All {{A}}', { A: 1 })).toEqual({ system: '', prompt: 'All 1' });
    expect(fill('{{A}} {{MISSING}}', { A: 'x' })).toBe('x {{MISSING}}');
  });
  it('keeps everything that changes per message out of the cached part of the chat prompt', () => {
    const t = fs.readFileSync('prompts/edit-command.md', 'utf8');
    const sys = t.slice(0, t.indexOf('<!-- context'));
    for (const v of ['HISTORY', 'COMMAND', 'WHERE', 'PLAYHEAD', 'CLIPS', 'TRANSCRIPT', 'AUDIO', 'LAYERS', 'PLAN', 'IMAGES', 'OVERLAYS', 'MARKERS']) expect(sys).not.toContain(`{{${v}}}`);
    const plan = fs.readFileSync('prompts/video-planner.md', 'utf8');
    expect(plan.slice(0, plan.indexOf('<!-- context'))).toContain('{{SOURCES}}');
    expect(plan.slice(0, plan.indexOf('<!-- context'))).not.toContain('{{CURRENT}}');
  });
});

const clip = (c: Partial<Clip> & Pick<Clip, 'lane' | 'start' | 'duration'>): Clip => ({ id: Math.random().toString(36).slice(2), ...c }) as Clip;

describe('timeline context', () => {
  it('lists graphics, titles, effects and sound, grouping repeats', () => {
    const e = emptyEdl();
    e.clips.push(
      clip({ lane: 'G1', start: 1, duration: 4, mg: { name: 'Lower third', params: { name: 'Efe', color: '#ff0000' }, layers: [] } } as any),
      clip({ lane: 'T2', start: 0, duration: 2, text: 'THE PHONE MOD' }),
      clip({ lane: 'A2', start: 0, duration: 60, name: 'synthwave', gain: -6 }),
      ...[2, 4, 6, 8, 10].map((t) => clip({ lane: 'X1', start: t, duration: 0.8, fx: { type: 'sticker', image: 'x', x: 0.5, y: 0.5, size: 0.1, anim: 'pop', label: '+1' } } as any)),
    );
    const s = layersContext(e);
    expect(s).toContain('graphic 1.0–5.0 s: Lower third (“Efe”)');
    expect(s).not.toContain('#ff0000');
    expect(s).toContain('title 0.0–2.0 s: “THE PHONE MOD”');
    expect(s).toContain('music 0.0–60.0 s: “synthwave” -6 dB');
    expect(s).toMatch(/sticker “\+1” ×5, at 2\.0, 4\.0, 6\.0, 8\.0, 10\.0 s/);
    expect(layersContext(emptyEdl())).toMatch(/Nothing yet/);
  });
  it('gives the plan script with section times', () => {
    const plan: any = {
      title: 'Phone mod',
      analysis: { one_liner: 'Smartphones in Minecraft' },
      shots: [{ id: 'sh1', title: 'Opening the phone', duration: 3 }, { id: 'sh2', title: 'Camera app', duration: 4 }],
      sections: [
        { id: 's1', heading: 'Hook', vo: 'What if Minecraft had phones?', onscreen: 'PHONES', graphic: 'title-punch', shots: ['sh1'] },
        { id: 's2', heading: 'Camera', vo: '', onscreen: '', graphic: 'none', shots: ['sh2'] },
      ],
    };
    const s = planContext(plan);
    expect(s).toContain('“Phone mod” (Smartphones in Minecraft)');
    expect(s).toMatch(/0\.0–3\.0 s \*\*Hook\*\* · VO “What if Minecraft had phones\?” · on screen “PHONES” · shots: Opening the phone/);
    expect(s).toMatch(/3\.0–7\.0 s \*\*Camera\*\*/);
    expect(planContext(null)).toBe('');
  });
  it('keeps the opening and the stretch around the playhead when the transcript is too long', () => {
    const words = Array.from({ length: 4000 }, (_, i) => ({ w: `w${i}`, start: i * 0.4 }));
    const s = transcriptContext(words, 1000, 3000);
    expect(s.length).toBeLessThanOrEqual(3200);
    expect(s).toContain('w0 '); // the opening
    expect(s).toContain(' w2500'); // 1000 s in
    expect(s).toContain('(left out)');
    expect(transcriptContext(words.slice(0, 20), 0)).not.toContain('left out');
  });
});
