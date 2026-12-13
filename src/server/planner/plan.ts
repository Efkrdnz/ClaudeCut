/** The planner: links → what the project is → a script and a shot list (Claude), and revisions of it. */
import { readResource } from '../config';
import { claudeJson } from '../ai/claude';
import { readSources } from './sources';
import { MG_TEMPLATES } from '../../shared/mgTemplates';
import { VIDEO_KINDS, type PlanInput, type PlanSection, type PlanShot, type VideoPlan } from '../../shared/plan';
import type { JobCtx } from '../jobs';

const MAX_ALL = 160_000;
const TEMPLATES = ['title-punch', 'chapter', 'lower-third', 'callout', 'stat-card', 'achievement', 'subscribe', 'clutch', 'countdown'];

interface Raw {
  analysis: VideoPlan['analysis'];
  title: string;
  title_options: string[];
  music: string;
  thumbnail: string;
  tips: string[];
  sections: { heading: string; vo: string; onscreen: string; graphic: string; shots: Omit<PlanShot, 'id' | 'n' | 'clip'>[] }[];
}

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, Number.isFinite(v) ? v : a));

/** Claude's answer → a plan with ids, numbered shots, known graphics and sane durations. */
export function toPlan(r: Raw, input: PlanInput, base: Pick<VideoPlan, 'sources' | 'reading'>, prev?: VideoPlan | null): VideoPlan {
  const shots: PlanShot[] = [];
  const sections: PlanSection[] = r.sections.map((s, i) => {
    const ids = s.shots.map((sh) => {
      const id = `sh${shots.length + 1}`;
      shots.push({
        id,
        n: shots.length + 1,
        title: sh.title.slice(0, 80),
        what: sh.what,
        setup: (sh.setup ?? []).filter(Boolean).slice(0, 12),
        camera: sh.camera ?? '',
        duration: +clamp(sh.duration, 1, 20).toFixed(1),
        feature: sh.feature ?? '',
      });
      return id;
    });
    return { id: `s${i + 1}`, heading: s.heading.slice(0, 60), vo: s.vo ?? '', onscreen: s.onscreen ?? '', graphic: MG_TEMPLATES.some((t) => t.id === s.graphic) ? s.graphic : 'none', shots: ids };
  });
  // a revision keeps what was already recorded: clips by shot title, voice-overs whose words didn't change
  if (prev) {
    const byTitle = new Map(prev.shots.filter((x) => x.clip).map((x) => [x.title.toLowerCase(), x.clip!]));
    for (const sh of shots) sh.clip = byTitle.get(sh.title.toLowerCase()) ?? null;
    const byVo = new Map(prev.sections.filter((x) => x.voice && x.voice.text === x.vo).map((x) => [x.vo.trim(), x.voice!]));
    for (const s of sections) s.voice = byVo.get(s.vo.trim()) ?? null;
  }
  return {
    version: 1,
    input,
    sources: base.sources,
    reading: base.reading,
    analysis: { ...r.analysis, features: r.analysis.features.map((f) => ({ ...f, wow: clamp(Math.round(f.wow), 1, 5) })) },
    title: r.title,
    title_options: r.title_options.slice(0, 6),
    music: r.music,
    thumbnail: r.thumbnail,
    tips: r.tips.slice(0, 8),
    sections,
    shots,
    timelineId: prev?.timelineId ?? null,
  };
}

/** For a revision: the current plan as Claude wrote it (no ids, clips or voice files). */
const planForPrompt = (p: VideoPlan) =>
  JSON.stringify({
    analysis: p.analysis,
    title: p.title,
    title_options: p.title_options,
    music: p.music,
    thumbnail: p.thumbnail,
    tips: p.tips,
    sections: p.sections.map((s) => ({ heading: s.heading, vo: s.vo, onscreen: s.onscreen, graphic: s.graphic, shots: s.shots.map((id) => p.shots.find((x) => x.id === id)).filter(Boolean).map((x) => ({ title: x!.title, what: x!.what, setup: x!.setup, camera: x!.camera, duration: x!.duration, feature: x!.feature, recorded: !!x!.clip })) })),
  });

export async function makePlan(input: PlanInput, ctx: JobCtx, opts: { prev?: VideoPlan | null; prevText?: string; change?: string } = {}): Promise<{ plan: VideoPlan; sourcesText: string }> {
  const prev = opts.prev ?? null;
  // a revision reuses what was read unless the links changed
  let sourcesText = '';
  let base: Pick<VideoPlan, 'sources' | 'reading'>;
  const sameLinks = prev && prev.input.links.join('\n') === input.links.join('\n');
  if (sameLinks && prev && opts.prevText) {
    sourcesText = opts.prevText;
    base = { sources: prev.sources, reading: prev.reading };
  } else {
    ctx.step('Reading the links', 0.05);
    const r = await readSources(input.links, (s) => ctx.step(s, 0.1));
    if (!r.sources.length && !input.notes.trim()) throw new Error(`Couldn’t read any of the links. ${r.notes.join(' ')}`.trim());
    let budget = MAX_ALL;
    sourcesText = r.sources
      .map((s) => {
        const t = s.text.slice(0, Math.max(4000, budget));
        budget -= t.length;
        return `### Source: ${s.title} (${s.kind}, ${s.url})\n${t}`;
      })
      .join('\n\n');
    base = { sources: r.sources.map((s) => ({ url: s.url, kind: s.kind, title: s.title, chars: s.text.length })), reading: r.notes };
  }
  const kind = VIDEO_KINDS.find((k) => k.id === input.kind) ?? VIDEO_KINDS[0];
  const current = prev
    ? `\n## The current plan\n${planForPrompt(prev)}\n\n## Change it\n"${(opts.change ?? '').replace(/"/g, '“')}"\nKeep everything the request doesn't mention (same section and shot titles where they stay, so recorded clips stay attached). Shots marked recorded: true are already filmed: keep them unless asked.\n`
    : '';
  const prompt = readResource('prompts/video-planner.md')
    .replace('{{SOURCES}}', sourcesText || '(no links: use the notes)')
    .replace('{{NOTES}}', input.notes.trim() || '(none)')
    .replace('{{KIND}}', kind.label)
    .replace('{{KIND_HINT}}', kind.hint)
    .replace('{{LENGTH}}', String(input.length))
    .replace('{{SHAPE}}', input.kind === 'short' ? 'vertical 9:16' : 'landscape 16:9')
    .replace('{{VOICE}}', input.voice === 'none' ? 'none: music and on-screen text only (leave every `vo` empty)' : input.voice === 'tts' ? 'a voice-over read by an AI voice (write it to be read aloud)' : 'the creator records the narration themselves')
    .replace('{{CURRENT}}', current)
    .replace('{{TEMPLATES}}', TEMPLATES.map((id) => `"${id}" (${MG_TEMPLATES.find((t) => t.id === id)?.hint ?? ''})`).join(', '));
  ctx.step(prev ? 'Changing the plan' : 'Planning the video', 0.35);
  const r = await claudeJson<Raw>({
    task: 'video-planner',
    tier: 'smart',
    timeoutMs: 8 * 60_000,
    system: 'You are a video producer inside a video editing app. You answer only with the structured plan.',
    prompt,
    schema: JSON.parse(readResource('schemas/video-plan.json')),
    validate: (x: Raw) => {
      if (!x.sections?.length) return 'The plan has no sections.';
      if (!x.sections.some((s) => s.shots?.length)) return 'The plan has no shots to record.';
      if (input.voice === 'none' && x.sections.some((s) => s.vo?.trim())) return 'Narration is off: every `vo` must be "".';
      return null;
    },
  });
  return { plan: toPlan(r, input, base, prev), sourcesText };
}
