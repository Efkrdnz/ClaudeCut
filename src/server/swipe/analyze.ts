/**
 * Swipe Analyzer pipeline:
 * (download) → ffprobe → scene scores → cuts → shots → keyframes → transcript → classification → stats.
 */
import fs from 'node:fs';
import path from 'node:path';
import { readResource } from '../config';
import { ensurePlayableMp4, extractFrame, pickCuts, probe, sceneScores } from '../media/ffmpeg';
import { download } from '../ingest/ytdlp';
import { transcribe } from '../transcribe';
import { geminiAvailable, geminiJson, uploadVideo, type UploadedVideo } from '../ai/gemini';
import { claudeJson, claudeStatus } from '../ai/claude';
import { computeStats, cutsToShots, heuristicRole } from '../../shared/stats';
import type { Shot, ShotRole, ShotType, Transcript } from '../../shared/types';
import type { JobCtx } from '../jobs';
import { mediaUrl, swipeDir, updateSwipe } from './repo';

export interface AnalyzeInput {
  id: string;
  url?: string | null;
  file?: string | null; // already-copied local file
  threshold?: number;
}

export async function analyzeSwipe(input: AnalyzeInput, ctx: JobCtx) {
  const dir = swipeDir(input.id);
  fs.mkdirSync(path.join(dir, 'frames'), { recursive: true });
  updateSwipe(input.id, { status: 'analyzing', error: null });

  try {
    let source = input.file ?? null;
    const meta: Record<string, unknown> = {};
    if (!source && input.url) {
      ctx.step('Downloading reel', 0.05);
      const d = await download(input.url, dir);
      source = d.file;
      Object.assign(meta, { views: d.views, likes: d.likes, comments: d.comments });
      updateSwipe(input.id, { title: d.title, creator: d.creator });
    }
    if (!source) throw new Error('No URL or file given');

    ctx.step('Preparing video', 0.15);
    const video = await ensurePlayableMp4(source, path.join(dir, 'video.mp4'));
    const p = await probe(video);
    updateSwipe(input.id, { video_path: video });

    ctx.step('Detecting cuts', 0.25);
    const scores = await sceneScores(video);
    const ranges = cutsToShots(pickCuts(scores, 0.28, input.threshold ?? 0.06), p.duration);

    ctx.step('Extracting keyframes', 0.4);
    const frames: string[] = [];
    for (let i = 0; i < ranges.length; i++) {
      const r = ranges[i];
      const f = path.join(dir, 'frames', `shot_${String(i + 1).padStart(3, '0')}.jpg`);
      await extractFrame(video, Math.min(r.start + (r.end - r.start) / 2, p.duration - 0.05), f);
      frames.push(f);
    }
    updateSwipe(input.id, { thumb_path: frames[0] ?? null });

    let uploaded: UploadedVideo | undefined;
    if (geminiAvailable()) {
      ctx.step('Uploading to Gemini', 0.5);
      uploaded = await uploadVideo(video);
    }

    ctx.step('Transcribing', 0.6);
    let transcript: Transcript;
    try {
      transcript = await transcribe(video, dir, uploaded);
    } catch (e) {
      transcript = { text: '', words: [], source: 'none' };
      meta.transcriptError = (e as Error).message;
    }

    const wordsIn = (s: number, e: number) =>
      transcript.words
        .filter((w) => {
          const mid = (w.start + w.end) / 2;
          return mid >= s && mid < e;
        })
        .map((w) => w.w)
        .join(' ');

    let shots: Shot[] = ranges.map((r, i) => ({
      index: i + 1,
      start: r.start,
      end: r.end,
      duration: Math.round((r.end - r.start) * 1000) / 1000,
      type: 'other' as ShotType,
      role: heuristicRole(r.start, r.end, p.duration),
      words: wordsIn(r.start, r.end),
      onscreen_text: '',
      notes: '',
      keyframe: mediaUrl(frames[i]) ?? undefined,
    }));

    ctx.step('Classifying shots', 0.75);
    const classifier = await classify(shots, uploaded, transcript).catch((e) => {
      meta.classifyError = (e as Error).message;
      return null;
    });
    if (classifier) shots = classifier.shots;
    meta.classifier = classifier?.by ?? 'heuristic';

    const stats = computeStats(p.duration, shots, transcript.words.length);
    updateSwipe(input.id, {
      status: 'ready',
      stats_json: JSON.stringify(stats),
      shots_json: JSON.stringify(shots),
      transcript_json: JSON.stringify(transcript),
      meta_json: JSON.stringify(meta),
    });
    return { id: input.id };
  } catch (e) {
    updateSwipe(input.id, { status: 'error', error: (e as Error).message });
    throw e;
  }
}

interface Labels {
  shots: { index: number; type: ShotType; role: ShotRole; onscreen_text: string; notes: string }[];
}

async function classify(shots: Shot[], video: UploadedVideo | undefined, t: Transcript) {
  const schema = JSON.parse(readResource('schemas/shot-classification.json'));
  const list = shots
    .map((s) => `${s.index}. ${s.start.toFixed(2)}–${s.end.toFixed(2)} s: "${s.words || '(no speech)'}"`)
    .join('\n');
  const prompt = readResource('prompts/shot-classifier.md').replace('{{SHOTS}}', list);

  let labels: Labels | null = null;
  let by = '';
  if (video) {
    labels = await geminiJson<Labels>({ task: 'shot-classifier', video, prompt, schema });
    by = 'gemini';
  } else if (claudeStatus().available && t.words.length) {
    // Text-only fallback: no frames, so the type is inferred from the words.
    labels = await claudeJson<Labels>({
      task: 'shot-classifier',
      tier: 'fast',
      system: 'You cannot see the video; infer shot types from speech only and prefer talking_head when someone is speaking.',
      prompt,
      schema,
    });
    by = 'claude (text only)';
  }
  if (!labels) return null;

  const byIndex = new Map(labels.shots.map((l) => [l.index, l]));
  const merged = shots.map((s) => {
    const l = byIndex.get(s.index);
    return l ? { ...s, type: l.type, role: l.role, onscreen_text: l.onscreen_text ?? '', notes: l.notes ?? '' } : s;
  });
  return { shots: enforceRoleOrder(merged), by };
}

/** Roles never go backwards (hook → setup → payoff → cta). */
export function enforceRoleOrder(shots: Shot[]): Shot[] {
  const order: ShotRole[] = ['hook', 'setup', 'payoff', 'cta'];
  let floor = 0;
  return shots.map((s) => {
    const r = Math.max(order.indexOf(s.role), floor);
    floor = r;
    return { ...s, role: order[r] };
  });
}
