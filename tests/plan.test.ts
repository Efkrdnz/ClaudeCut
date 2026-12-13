import { describe, expect, it } from 'vitest';
import zlib from 'node:zlib';
import { buildPlanEdl, planLength, sectionLength, shotFromName, voSeconds, type VideoPlan } from '../src/shared/plan';
import { htmlToText, rankRepoFile, squeezeLang, untar } from '../src/server/planner/sources';
import { toPlan } from '../src/server/planner/plan';
import { placeAsset } from '../src/shared/place';
import { emptyEdl } from '../src/shared/edl';

const input = { links: [], notes: '', kind: 'showcase' as const, length: 30, voice: 'tts' as const, ttsVoice: 'Puck', ttsStyle: 'hype' };
const raw = {
  analysis: { name: 'Mod', one_liner: '', summary: '', audience: '', features: [{ name: 'A', what: '', wow: 9, show: '' }], hooks: [] },
  title: 'T',
  title_options: ['T'],
  music: '',
  thumbnail: '',
  tips: [],
  sections: [
    { heading: 'Hook', vo: 'one two three four five six seven eight nine ten eleven twelve thirteen', onscreen: 'WOW', graphic: 'title-punch', shots: [{ title: 'Boom', what: '', setup: ['/give @s mod:boom'], camera: '', duration: 3, feature: 'A' }] },
    { heading: 'Outro', vo: '', onscreen: '', graphic: 'nonsense', shots: [{ title: 'Wave', what: '', setup: [], camera: '', duration: 2, feature: '' }, { title: 'Logo', what: '', setup: [], camera: '', duration: 40, feature: '' }] },
  ],
};

describe('video plans', () => {
  it('numbers shots, clamps values, drops unknown graphics', () => {
    const p = toPlan(raw, input, { sources: [], reading: [] });
    expect(p.shots.map((s) => [s.id, s.n, s.duration])).toEqual([
      ['sh1', 1, 3],
      ['sh2', 2, 2],
      ['sh3', 3, 20],
    ]);
    expect(p.sections[1].graphic).toBe('none');
    expect(p.analysis.features[0].wow).toBe(5);
  });
  it('a revision keeps clips by shot title and voice-overs whose words stayed', () => {
    const p = toPlan(raw, input, { sources: [], reading: [] });
    p.shots[1].clip = { assetId: 'a', url: '/media/a.mp4', name: 'wave', duration: 5 };
    p.sections[0].voice = { assetId: 'v', url: '/media/v.wav', duration: 4, source: 'tts', text: p.sections[0].vo };
    const r2 = { ...raw, sections: [raw.sections[1], { ...raw.sections[0], vo: 'changed words' }] };
    const q = toPlan(r2, input, { sources: [], reading: [] }, p);
    expect(q.shots.find((s) => s.title === 'Wave')!.clip!.assetId).toBe('a');
    expect(q.sections.find((s) => s.heading === 'Hook')!.voice).toBeNull();
  });
  it('sections stretch to the narration', () => {
    const p = toPlan(raw, input, { sources: [], reading: [] });
    expect(voSeconds(p.sections[0].vo)).toBeCloseTo(13 / 2.6);
    expect(sectionLength(p, p.sections[0])).toBeCloseTo(13 / 2.6 + 0.5); // longer than its 3 s shot
    expect(planLength(p)).toBeCloseTo(13 / 2.6 + 0.5 + 22);
  });
  it('recordings are matched to shots by their names', () => {
    expect(shotFromName('shot 3', 10)).toBe(3);
    expect(shotFromName('S07_casino', 10)).toBe(7);
    expect(shotFromName('03 - crafting', 10)).toBe(3);
    expect(shotFromName('2026-12-13 18-04-11', 30)).toBe(null);
    expect(shotFromName('Replay_2026-12-13_18-04-11.mp4', 30)).toBe(null);
    expect(shotFromName('Shot_12.mp4', 30)).toBe(12);
    expect(shotFromName('mineshaft run', 30)).toBe(null);
    expect(shotFromName('take_12', 10)).toBe(null); // only 10 shots
  });
  it('builds a sequence: clips on V1 with their sound, VO on the Voice track, titles, cards for missing shots, markers', () => {
    const p: VideoPlan = toPlan(raw, input, { sources: [], reading: [] });
    p.shots[0].clip = { assetId: 'a', url: '/media/a.mp4', name: 'a', duration: 10 };
    p.sections[0].voice = { assetId: 'v', url: '/media/v.wav', duration: 5, source: 'tts', text: p.sections[0].vo };
    const e = buildPlanEdl(p, { w: 1920, h: 1080 });
    const v1 = e.clips.filter((c) => c.lane === 'V1');
    expect(v1).toHaveLength(1);
    expect(v1[0].duration).toBeCloseTo(5.5); // stretched to the 5 s voice + 0.5
    expect(e.clips.find((c) => c.lane === 'A3')!.linkId).toBe(v1[0].linkId);
    expect(e.clips.find((c) => c.lane === 'A1')!.src).toBe('/media/v.wav');
    const g = e.clips.filter((c) => c.lane === 'G1');
    expect(g.some((c) => c.mg?.params && Object.values(c.mg.params).includes('WOW'))).toBe(true);
    expect(g.filter((c) => c.name?.startsWith('To record'))).toHaveLength(2);
    expect(e.markers.map((m) => m.label)).toEqual(['Hook', 'Outro']);
    expect(e.width).toBe(1920);
  });
  it('voice recordings go on the Voice track', () => {
    const a = { id: 'v', kind: 'voice', url: '/media/v.m4a', name: 'VO', duration: 4, width: null, height: null, hasAudio: true, thumb: null, note: '', builtin: false, projectId: null } as any;
    const r = placeAsset(emptyEdl(), a, 2);
    expect('edl' in r && r.edl.clips[0].lane).toBe('A1');
  });
});

describe('reading a project', () => {
  it('ranks the files that explain a mod first', () => {
    expect(rankRepoFile('README.md')).toBeGreaterThan(rankRepoFile('src/main/java/x/ModItems.java'));
    expect(rankRepoFile('src/main/resources/fabric.mod.json')).toBeGreaterThan(rankRepoFile('src/film/resources/fabric.mod.json'));
    expect(rankRepoFile('src/main/java/x/ModItems.java')).toBeGreaterThan(rankRepoFile('src/main/java/x/mixin/FooMixin.java'));
    expect(rankRepoFile('build/libs/x.jar')).toBe(-1);
    expect(rankRepoFile('src/main/resources/assets/x/lang/en_us.json')).toBeGreaterThan(50);
  });
  it('reads lang files and pages as text', () => {
    expect(squeezeLang('{"item.blockphone.phone":"Phone","key.blockphone.open":"Open phone"}')).toBe('item.phone: Phone\nkey.open: Open phone');
    expect(htmlToText('<h2>Features</h2><ul><li>Phones &amp; apps</li></ul><script>x</script>')).toBe('## Features\n• Phones & apps');
  });
  it('unpacks a GitHub archive', () => {
    const entry = (name: string, body: string, type = '0') => {
      const h = Buffer.alloc(512);
      h.write(name, 0);
      h.write(body.length.toString(8).padStart(11, '0'), 124);
      h.write(type, 156);
      const b = Buffer.alloc(Math.ceil(body.length / 512) * 512);
      b.write(body);
      return Buffer.concat([h, b]);
    };
    const pax = 'path=owner-repo-abc/a/very/long/name.txt\n';
    const tar = Buffer.concat([entry('pax_global_header', '52 comment=abc\n', 'g'), entry('owner-repo-abc/README.md', '# Hi'), entry('x', `${pax.length + 3} ${pax}`, 'x'), entry('ignored', 'long'), Buffer.alloc(1024)]);
    const files = untar(zlib.gzipSync(tar));
    expect([...files.keys()]).toEqual(['README.md', 'a/very/long/name.txt']);
    expect(files.get('README.md')!.toString()).toBe('# Hi');
  });
});

import { ttsPrompt, spokeTooLong } from '../src/server/ai/tts';
describe('tts prompt', () => {
  it('keeps the direction apart from the words, and sends bare words without one', () => {
    const p = ttsPrompt('Welcome to the mod.', 'Calm and natural.');
    expect(p.endsWith('#### TRANSCRIPT\nWelcome to the mod.')).toBe(true);
    expect(p.indexOf('Calm and natural.')).toBeLessThan(p.indexOf('#### TRANSCRIPT'));
    expect(ttsPrompt('Welcome to the mod.', '')).toBe('Welcome to the mod.');
  });
  it('spots audio far longer than the script', () => {
    const text = 'one two three four five six seven eight nine ten eleven twelve thirteen';
    expect(spokeTooLong(text, 5)).toBe(false);
    expect(spokeTooLong(text, 14)).toBe(true);
  });
});
