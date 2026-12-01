/**
 * "Adapt to my topic": format transfer from a swipe's shot structure to a new script in the
 * brand's voice. Shot count, durations, roles and slots are fixed by code; Claude only writes
 * the words, the on-screen text and the visual direction.
 */
import { readResource } from '../config';
import { db } from '../db';
import { claudeJson } from '../ai/claude';
import { getSwipe } from '../swipe/repo';
import { planShots, sectionHeading, spokenWords } from '../../shared/script';
import { ROLE_LABEL, SLOT_LABEL, SHOT_TYPE_LABEL, type PlannedShot, type Script } from '../../shared/types';
import type { JobCtx } from '../jobs';
import { getScript, insertScript, updateScript } from './repo';
import { nanoid } from 'nanoid';

export interface AdaptInput {
  swipe_id: string;
  topic: string;
  brand_id: string | null;
  notes?: string;
  script_id?: string | null; // rewrite this script in place instead of creating one
  type?: Script['type'];
}

interface Answer {
  title: string;
  hook_alternatives: string[];
  segments: { shot_index: number; script: string; on_screen_text: string; visual: string }[];
}

export function buildAdaptPrompt(input: AdaptInput) {
  const swipe = getSwipe(input.swipe_id);
  if (!swipe || swipe.status !== 'ready' || !swipe.stats) throw new Error('That swipe has not finished analyzing');
  if (!swipe.shots.length) throw new Error('That swipe has no shots');
  const brand = input.brand_id ? (db.prepare('SELECT * FROM brands WHERE id=?').get(input.brand_id) as any) : null;
  const plan = planShots(swipe.shots, swipe.stats.wordsPerSec);
  const esc = (s: string) => s.replace(/\|/g, '/').replace(/\s+/g, ' ').trim();
  const table = swipe.shots
    .map((s, i) => {
      const what = [s.words && `“${esc(s.words)}”`, s.onscreen_text && `text: ${esc(s.onscreen_text)}`, s.notes && esc(s.notes), SHOT_TYPE_LABEL[s.type]]
        .filter(Boolean)
        .join(' / ');
      return `| ${s.index} | ${ROLE_LABEL[s.role]} | ${SLOT_LABEL[plan[i].slot]} | ${s.duration.toFixed(1)} | ${plan[i].word_budget} | ${what} |`;
    })
    .join('\n');
  const prompt = readResource('prompts/format-transfer.md')
    .replaceAll('{{BRAND}}', brand?.name ?? 'the creator (no brand selected)')
    .replaceAll('{{VOICE}}', brand?.voice_md?.trim() || '(No voice guide. Write plainly, direct, second person.)')
    .replaceAll('{{TOPIC}}', input.topic.trim())
    .replaceAll('{{NOTES}}', input.notes?.trim() ? `Extra direction from the creator:\n${input.notes.trim()}` : '')
    .replaceAll('{{DURATION}}', swipe.stats.duration.toFixed(1))
    .replaceAll('{{SHOTS}}', String(swipe.shots.length))
    .replaceAll('{{WPS}}', (swipe.stats.wordsPerSec || 2.6).toFixed(1))
    .replaceAll('{{TABLE}}', table)
    .replaceAll('{{TRANSCRIPT}}', swipe.transcript?.text?.trim() || '(no transcript; the reel is mostly visual)');
  return { swipe, brand, plan, prompt };
}

export async function adaptToTopic(input: AdaptInput, ctx: JobCtx) {
  ctx.step('Reading the swipe’s structure', 0.05);
  const { swipe, brand, plan, prompt } = buildAdaptPrompt(input);
  const n = plan.length;

  ctx.step(`Claude is writing ${n} shots`, 0.15);
  const ans = await claudeJson<Answer>({
    task: 'format-transfer',
    tier: 'smart',
    timeoutMs: 6 * 60_000,
    system: 'You are an expert short-form scriptwriter who transfers proven formats to new topics.',
    prompt,
    schema: JSON.parse(readResource('schemas/format-transfer.json')),
    validate: (r: Answer) => {
      if (!Array.isArray(r.segments) || r.segments.length !== n) return `Expected exactly ${n} segments, got ${r.segments?.length ?? 0}.`;
      const bad = r.segments.findIndex((s, i) => s.shot_index !== i + 1);
      if (bad >= 0) return `Segment ${bad + 1} has shot_index ${r.segments[bad].shot_index}; indices must run 1..${n} in order.`;
      return null;
    },
  });

  ctx.step('Building the script', 0.9);
  const shotList: PlannedShot[] = plan.map((p, i) => ({
    ...p,
    on_screen_text: ans.segments[i].on_screen_text ?? '',
    visual: ans.segments[i].visual ?? '',
  }));
  const body = shotList
    .map((p, i) => `${sectionHeading(p, ROLE_LABEL[p.role], SLOT_LABEL[p.slot])}\n${ans.segments[i].script.trim()}`)
    .join('\n\n');

  // Budget check (informational; the editor shows per-shot meters too)
  const warnings: string[] = [];
  shotList.forEach((p, i) => {
    const w = spokenWords(ans.segments[i].script);
    if (p.word_budget > 0 && Math.abs(w - p.word_budget) / p.word_budget > 0.4) warnings.push(`Shot ${p.index}: ${w} words vs budget ${p.word_budget}`);
  });

  const meta = { prompt, hook_alternatives: ans.hook_alternatives ?? [], adapted_by: 'claude', warnings };
  const fields = {
    body,
    topic: input.topic,
    swipe_id: swipe.id,
    brand_id: brand?.id ?? null,
    shot_list: shotList,
    meta,
  };

  // Hook alternatives go to the brand's Hook Bank.
  const ins = db.prepare("INSERT INTO hooks (id,text,brand_id,source) VALUES (?,?,?,'ai')");
  for (const h of ans.hook_alternatives ?? []) if (h.trim()) ins.run(nanoid(10), h.trim(), brand?.id ?? null);

  let script;
  if (input.script_id && getScript(input.script_id)) {
    script = updateScript(input.script_id, fields);
  } else {
    script = insertScript({ title: ans.title || input.topic.slice(0, 60), type: input.type ?? 'ig_reel', tags: swipe.tags, ...fields });
  }
  return { script_id: script!.id };
}
