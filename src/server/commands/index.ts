/**
 * AI edit commands: words on the timeline (for phrase triggers) + Claude's plan + the moments.
 * The editor reviews the moments and applies the plan as one undoable step.
 */
import fs from 'node:fs';
import path from 'node:path';
import { db } from '../db';
import { readResource } from '../config';
import { claudeJson } from '../ai/claude';
import { geminiAvailable, uploadVideo } from '../ai/gemini';
import { transcribe, whisperAvailable } from '../transcribe';
import { mediaPath } from '../media/paths';
import { SFX_NAMES } from '../media/sfx';
import { rowToAsset } from '../routes/assets';
import { clipEnd, edlDuration, type Edl } from '../../shared/edl';
import { resolveTrigger, type EditPlan, type Moment } from '../../shared/fxbuild';
import type { TWord } from '../../shared/align';
import type { JobCtx } from '../jobs';

/** Words of one media file (source time), cached. */
async function sourceWords(src: string, allowTranscribe: boolean): Promise<{ words: TWord[]; source: string }> {
  const file = mediaPath(src);
  // Recorded takes already carry a transcript.
  const takes = db.prepare("SELECT transcript_json, files_json FROM takes WHERE transcript_json IS NOT NULL AND files_json LIKE ?").all(`%${path.basename(file)}%`) as any[];
  for (const t of takes) {
    const tr = JSON.parse(t.transcript_json);
    if (tr?.words?.length && tr.source !== 'prompter') return { words: tr.words, source: tr.source };
  }
  const cache = `${file}.words.json`;
  if (fs.existsSync(cache)) return JSON.parse(fs.readFileSync(cache, 'utf8'));
  if (!allowTranscribe || !(whisperAvailable() || geminiAvailable())) {
    const pr = takes.find((t) => JSON.parse(t.transcript_json)?.words?.length);
    return pr ? { words: JSON.parse(pr.transcript_json).words, source: 'prompter' } : { words: [], source: 'none' };
  }
  const up = !whisperAvailable() && geminiAvailable() ? await uploadVideo(file) : undefined;
  const t = await transcribe(file, path.dirname(file), up);
  const r = { words: t.words, source: t.source };
  fs.writeFileSync(cache, JSON.stringify(r));
  return r;
}

/** Spoken words in timeline time, from the voice lane (or unmuted picture when there's no voice). */
export async function timelineWords(e: Edl, allowTranscribe = true) {
  const voice = e.clips.filter((c) => c.src && !c.muted && (c.lane === 'A1' || ((c.lane === 'V1' || c.lane === 'V2') && !e.clips.some((x) => x.lane === 'A1' && x.linkId && x.linkId === c.linkId))));
  const out: TWord[] = [];
  const sources = new Set<string>();
  for (const c of voice.sort((a, b) => a.start - b.start)) {
    const { words, source } = await sourceWords(c.src!, allowTranscribe);
    if (words.length) sources.add(source);
    const a = c.in ?? 0;
    const b = a + c.duration;
    for (const w of words) if (w.start >= a - 0.05 && w.start < b) out.push({ w: w.w, start: c.start + (w.start - a), end: Math.min(clipEnd(c), c.start + (w.end - a)) });
  }
  out.sort((x, y) => x.start - y.start);
  return { words: out, source: [...sources].join('+') || 'none' };
}

const fmt = (t: number) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;

export interface CommandInput {
  command: string;
  edl: Edl;
  playhead: number;
  selection: { start: number; end: number } | null;
}

export async function runCommand(inp: CommandInput, ctx: JobCtx): Promise<{ plan: EditPlan; moments: Moment[]; wordsSource: string }> {
  ctx.step('Reading what’s said on the timeline', 0.1);
  const { words, source } = await timelineWords(inp.edl);
  const duration = edlDuration(inp.edl);
  // Transcript as short timestamped lines (kept compact).
  const lines: string[] = [];
  for (let i = 0; i < words.length; i += 8) lines.push(`[${fmt(words[i].start)}] ${words.slice(i, i + 8).map((w) => w.w).join(' ')}`);
  let transcript = lines.join('\n');
  if (transcript.length > 9000) transcript = transcript.slice(0, 9000) + '\n… (truncated)';
  const images = (db.prepare("SELECT * FROM assets WHERE kind='image' ORDER BY rowid DESC LIMIT 60").all() as any[]).map(rowToAsset);

  const prompt = readResource('prompts/edit-command.md')
    .replace('{{COMMAND}}', inp.command.replace(/"/g, '“'))
    .replace('{{DURATION}}', duration.toFixed(1))
    .replace('{{W}}', String(inp.edl.width))
    .replace('{{H}}', String(inp.edl.height))
    .replace('{{PLAYHEAD}}', inp.playhead.toFixed(2))
    .replace('{{SELECTION}}', inp.selection ? ` Selected clip: ${inp.selection.start.toFixed(2)}–${inp.selection.end.toFixed(2)} s.` : '')
    .replace('{{MARKERS}}', inp.edl.markers.length ? inp.edl.markers.map((m) => `${m.t.toFixed(2)} s${m.label ? ` (${m.label})` : ''}`).join(', ') : 'none')
    .replace('{{TRANSCRIPT_NOTE}}', words.length ? `${words.length} words (${source})` : 'none available (no transcriber set up, or no speech)')
    .replace('{{TRANSCRIPT}}', transcript || '(none)')
    .replace('{{IMAGES}}', images.length ? images.map((a) => `${a.id} = "${a.name}"`).join(', ') : 'none (use an emoji)')
    .replace('{{SFX}}', SFX_NAMES.join(', '));

  ctx.step('Claude is planning the edit', 0.35);
  const plan = await claudeJson<EditPlan>({
    task: 'edit-command',
    tier: 'smart',
    timeoutMs: 4 * 60_000,
    system: 'You are the effects editor inside a video editing app. You answer only with the structured plan.',
    prompt,
    schema: JSON.parse(readResource('schemas/edit-command.json')),
    validate: (p: EditPlan) => {
      if (!p.actions?.length) return 'The plan has no actions.';
      if (p.trigger.kind === 'phrase' && !p.trigger.phrase?.trim()) return 'A phrase trigger needs the phrase.';
      return null;
    },
  });
  plan.notes ??= [];

  ctx.step('Finding the moments', 0.9);
  const moments = resolveTrigger(plan.trigger, { words, markers: inp.edl.markers.map((m) => ({ t: m.t, label: m.label })), playhead: inp.playhead, selection: inp.selection, duration });
  if (plan.trigger.kind === 'phrase' && !words.length) plan.notes.push('There is no transcript for this timeline, so the phrase can’t be found. Set up whisper.cpp or Gemini, or drop markers (M) and say “at the markers”.');
  else if (plan.trigger.kind === 'phrase' && !moments.length) plan.notes.push(`“${plan.trigger.phrase}” wasn’t found in what’s said. Try different wording, or drop markers (M).`);
  if (plan.trigger.kind === 'markers' && !moments.length) plan.notes.push('No markers yet: play the video and press M at each moment, then press “Find again”.');
  return { plan, moments, wordsSource: source };
}
