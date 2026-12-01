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
import { clipEnd, edlDuration, srcAt, srcSpan, tlAt, type Edl } from '../../shared/edl';
import { detectBorders } from '../media/borders';
import { resolveTrigger, scopeTargets, type EditPlan, type Moment } from '../../shared/fxbuild';
import type { TWord } from '../../shared/align';
import { alignBoxes, srcToOut, type Track } from '../../shared/track';
import type { Region } from '../../shared/fx';
import type { Clip } from '../../shared/edl';
import { probe } from '../media/ffmpeg';
import { peaks } from '../media/peaks';
import type { SourceInfo } from '../../shared/cleanup';
import { packReady, packTrack } from '../vision/pack';
import { findEventsCached, snapToSound, visionProvider } from '../vision';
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
    const b = a + srcSpan(c);
    for (const w of words) if (w.start >= a - 0.05 && w.start < b) out.push({ w: w.w, start: tlAt(c, w.start), end: Math.min(clipEnd(c), tlAt(c, w.end)) });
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
  selectedIds?: string[];
}

/** Changes to existing clips (crop / colour) worked out on the server, applied by the app in the same undo step. */
export interface ClipPatch {
  id: string;
  set: Partial<Clip>;
}

const dimsCache = new Map<string, Promise<{ w: number; h: number }>>();
const srcDims = (src: string) => {
  let p = dimsCache.get(src);
  if (!p) {
    p = probe(mediaPath(src)).then((r) => ({ w: r.width, h: r.height }));
    dimsCache.set(src, p);
    p.catch(() => dimsCache.delete(src));
  }
  return p;
};

/** The picture clips, for Claude: which are there, what they show, what's selected. */
async function clipsContext(inp: CommandInput): Promise<string> {
  const pics = inp.edl.clips.filter((c) => (c.lane === 'V1' || c.lane === 'V2') && c.src).sort((a, b) => a.start - b.start);
  const files = [...new Set(pics.map((c) => c.src!))];
  const lines: string[] = [];
  for (const c of pics.slice(0, 40)) {
    const d = await srcDims(c.src!).catch(() => null);
    const file = files.indexOf(c.src!) + 1;
    const bits = [
      `${c.lane} ${c.start.toFixed(1)}–${clipEnd(c).toFixed(1)} s`,
      `video #${file}${d ? ` (${d.w}×${d.h})` : ''}`,
      c.name ? `"${c.name}"` : '',
      c.crop ? 'cropped' : '',
      c.tf?.scale && c.tf.scale !== 1 ? `scale ${c.tf.scale}` : '',
      c.kf?.scale?.length ? 'zoom keyframes' : '',
      c.color ? 'colour graded' : '',
      c.speed && c.speed !== 1 ? `${c.speed}×` : '',
      inp.selectedIds?.includes(c.id) ? 'SELECTED' : '',
      inp.playhead >= c.start && inp.playhead < clipEnd(c) ? 'under the playhead' : '',
    ].filter(Boolean);
    lines.push(`- ${bits.join(', ')}`);
  }
  if (pics.length > 40) lines.push(`- … and ${pics.length - 40} more`);
  return lines.length ? `${pics.length} picture clip(s) from ${files.length} video file(s):\n${lines.join('\n')}` : 'No picture clips yet.';
}

/** Crop / adjust actions → per-clip changes (detecting bars and the fill scale per source video). */
async function resolvePatches(plan: EditPlan, inp: CommandInput, moments: Moment[], ctx: JobCtx): Promise<ClipPatch[]> {
  const e = inp.edl;
  const anchor =
    e.clips.find((c) => inp.selectedIds?.includes(c.id) && (c.lane === 'V1' || c.lane === 'V2') && c.src) ??
    ['V2', 'V1'].map((l) => e.clips.find((c) => c.lane === l && c.src && inp.playhead >= c.start && inp.playhead < clipEnd(c))).find(Boolean) ??
    e.clips.find((c) => c.lane === 'V1' && c.src) ??
    null;
  const patches = new Map<string, Partial<Clip>>();
  const patch = (id: string, p: Partial<Clip>) => patches.set(id, { ...(patches.get(id) ?? {}), ...p });
  for (const a of plan.actions.filter((x) => x.type === 'crop' || x.type === 'adjust')) {
    let targets = scopeTargets(e, a.scope ?? 'same_source', inp.selectedIds ?? [], anchor);
    if ((a.scope ?? 'same_source') === 'at_moments') {
      targets = moments
        .map((m) => ['V2', 'V1'].map((l) => e.clips.find((c) => c.lane === l && c.src && m.t >= c.start && m.t < clipEnd(c))).find(Boolean))
        .filter((c): c is Clip => !!c);
    }
    if (!targets.length) {
      plan.notes.push('There’s no video on the timeline to change.');
      continue;
    }
    if (a.type === 'adjust') {
      for (const c of targets) patch(c.id, { color: { ...(c.color ?? {}), ...(a.grade ?? {}) } });
      continue;
    }
    // crop: per source video (all its clips get the same crop)
    const bySrc = new Map<string, Clip[]>();
    for (const c of targets) bySrc.set(c.src!, [...(bySrc.get(c.src!) ?? []), c]);
    for (const [src, cs] of bySrc) {
      let crop = { l: a.crop?.l ?? 0, t: a.crop?.t ?? 0, r: a.crop?.r ?? 0, b: a.crop?.b ?? 0 };
      if (a.detect === 'bars') {
        ctx.step(`Looking for the taskbar / window bars in ${path.basename(src)}`, 0.6);
        const from = Math.min(...cs.map((c) => c.in ?? 0));
        const to = Math.max(...cs.map((c) => (c.in ?? 0) + srcSpan(c)));
        const found = await detectBorders(mediaPath(src), from, to).catch(() => null);
        if (!found || (!found.l && !found.t && !found.r && !found.b)) {
          plan.notes.push(`Didn’t find bars to cut off in ${path.basename(src)}${found?.found.length ? ` (${found.found.join('; ')})` : ''}. Crop it by hand in Inspector → Crop.`);
          if (!a.crop) continue;
        } else {
          crop = { l: Math.max(crop.l, found.l), t: Math.max(crop.t, found.t), r: Math.max(crop.r, found.r), b: Math.max(crop.b, found.b) };
          plan.notes.push(`${path.basename(src)}: found ${found.found.join(', ')}; cut off on ${cs.length} clip${cs.length === 1 ? '' : 's'}.`);
        }
      }
      const r4 = (v: number) => Math.round(Math.max(0, Math.min(0.45, v)) * 10000) / 10000;
      crop = { l: r4(crop.l), t: r4(crop.t), r: r4(crop.r), b: r4(crop.b) };
      const any = crop.l || crop.t || crop.r || crop.b;
      let fill = 1;
      if (any && a.fill !== false) {
        const d = await srcDims(src).catch(() => null);
        if (d) {
          const cw = d.w * (1 - crop.l - crop.r);
          const ch = d.h * (1 - crop.t - crop.b);
          fill = Math.max(e.width / cw, e.height / ch) / Math.min(e.width / cw, e.height / ch);
        }
      }
      for (const c of cs) {
        const set: Partial<Clip> = { crop: any ? crop : undefined };
        if (fill > 1.0005) {
          // fill the frame: base scale, and any zoom keyframes scaled with it
          set.tf = { ...(c.tf ?? {}), scale: Math.round(fill * 10000) / 10000 };
          if (c.kf?.scale?.length) set.kf = { ...c.kf, scale: c.kf.scale.map((k) => ({ ...k, v: Math.round(k.v * fill * 10000) / 10000 })) };
        }
        patch(c.id, set);
      }
    }
  }
  return [...patches.entries()].map(([id, set]) => ({ id, set }));
}

/** Words + waveform of every main-video source, for clean-up (cuts are computed in the app so options can change live). */
export async function cleanupSources(e: Edl, needWords: boolean, ctx?: JobCtx): Promise<{ sources: Record<string, SourceInfo>; wordsSource: string }> {
  const srcs = [...new Set(e.clips.filter((c) => c.lane === 'V1' && c.src && !/\.(png|jpe?g|webp|gif)$/i.test(c.src)).map((c) => c.src!))];
  const out: Record<string, SourceInfo> = {};
  const via = new Set<string>();
  for (const [i, src] of srcs.entries()) {
    ctx?.step(`Listening to ${path.basename(src)}`, 0.1 + (0.8 * i) / Math.max(1, srcs.length));
    const file = mediaPath(src);
    if (!fs.existsSync(file)) continue;
    const w = needWords ? await sourceWords(src, true).catch(() => ({ words: [] as TWord[], source: 'none' })) : { words: [] as TWord[], source: 'none' };
    if (w.words.length) via.add(w.source);
    const pk = await peaks(file).catch(() => null);
    out[src] = { words: w.words, peaks: pk && pk.peaks.length ? pk : null };
  }
  return { sources: out, wordsSource: [...via].join('+') || 'none' };
}

export async function runCommand(
  inp: CommandInput,
  ctx: JobCtx,
): Promise<{ plan: EditPlan; moments: Moment[]; wordsSource: string; cleanup?: { sources: Record<string, SourceInfo> }; patches?: ClipPatch[] }> {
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
    .replace('{{SFX}}', SFX_NAMES.join(', '))
    .replace('{{CLIPS}}', await clipsContext(inp))
    .replace('{{VISION}}', visionProvider() ? 'ON: you can use `visual` triggers and `target_object`' : 'OFF (no Gemini key): use markers for visual moments and needs_region for on-screen targets');

  ctx.step('Claude is planning the edit', 0.35);
  const plan = await claudeJson<EditPlan>({
    task: 'edit-command',
    tier: 'smart',
    timeoutMs: 4 * 60_000,
    system: 'You are the effects editor inside a video editing app. You answer only with the structured plan.',
    prompt,
    schema: JSON.parse(readResource('schemas/edit-command.json')),
    validate: (p: EditPlan) => {
      if (p.operation?.type === 'cleanup') return null;
      if (!p.actions?.length) return 'The plan has no actions.';
      if (p.trigger.kind === 'phrase' && !p.trigger.phrase?.trim()) return 'A phrase trigger needs the phrase.';
      if (p.trigger.kind === 'visual' && !p.trigger.event?.trim()) return 'A visual trigger needs the event description.';
      return null;
    },
  });
  plan.notes ??= [];
  plan.actions ??= [];

  if (plan.operation?.type === 'cleanup') {
    const o = plan.operation;
    const needWords = !!(o.fillers || o.speech_only || o.captions);
    const r = await cleanupSources(inp.edl, needWords, ctx);
    if (!Object.keys(r.sources).length) plan.notes.push('There is no video on the main picture lane (V1) to clean up.');
    if (needWords && r.wordsSource === 'none') plan.notes.push('No transcript (set up whisper.cpp or a Gemini key), so filler words, speech-only and captions are off. Silence cutting from the waveform still works.');
    return { plan, moments: [], wordsSource: r.wordsSource, cleanup: { sources: r.sources } };
  }

  ctx.step('Finding the moments', 0.5);
  const vision = visionProvider();
  let moments: Moment[] = resolveTrigger(plan.trigger, { words, markers: inp.edl.markers.map((m) => ({ t: m.t, label: m.label })), playhead: inp.playhead, selection: inp.selection, duration });

  if (plan.trigger.kind === 'visual') {
    if (!vision) {
      plan.notes.push('Visual search needs a Gemini API key. For now, drop markers (M) at each moment and say “at the markers”.');
    } else {
      ctx.step('Watching the footage for the moments', 0.55);
      moments = await visualMoments(inp.edl, plan.trigger.event!, !!plan.trigger.snap_to_sound, vision);
      if (!moments.length) plan.notes.push(`Didn’t see “${plan.trigger.event}” happen. Try describing it differently, or drop markers (M).`);
    }
  }

  // Locate the target object around each moment so effects can sit on / follow it.
  const wantsTarget = plan.actions.some((a) => a.at_region);
  if (wantsTarget && plan.target_object?.trim() && vision && moments.length) {
    ctx.step(`Locating “${plan.target_object}”`, 0.8);
    const off = Math.min(0, ...plan.actions.filter((a) => a.at_region).map((a) => a.offset ?? 0));
    const span = Math.max(0.6, ...plan.actions.filter((a) => a.at_region).map((a) => (a.offset ?? 0) + (a.duration ?? 1)));
    const masks = plan.actions.some((a) => a.at_region && a.type === 'flash');
    await locateTracks(inp.edl, moments.slice(0, 30), plan.target_object, off, span, vision, { masks });
    const missed = moments.slice(0, 30).filter((m) => !m.track?.some((k) => k.boxes.length)).length;
    if (missed) plan.notes.push(`Couldn’t find “${plan.target_object}” at ${missed} moment(s); those fall back to a drawn region or the whole frame.`);
    plan.needs_region = missed > 0 && plan.needs_region;
  } else if (wantsTarget && plan.target_object?.trim() && !vision) {
    plan.needs_region = true;
    plan.region_prompt ||= `Drag a box around the ${plan.target_object}`;
  }

  if (plan.trigger.kind === 'phrase' && !words.length) plan.notes.push('There is no transcript for this timeline, so the phrase can’t be found. Set up whisper.cpp or Gemini, or drop markers (M) and say “at the markers”.');
  else if (plan.trigger.kind === 'phrase' && !moments.length) plan.notes.push(`“${plan.trigger.phrase}” wasn’t found in what’s said. Try different wording, or drop markers (M).`);
  if (plan.trigger.kind === 'markers' && !moments.length) plan.notes.push('No markers yet: play the video and press M at each moment, then press “Find again”.');
  const patches = plan.actions.some((a) => a.type === 'crop' || a.type === 'adjust') ? await resolvePatches(plan, inp, moments, ctx) : [];
  return { plan, moments, wordsSource: source, patches };
}

/** Picture source on top at timeline time t (V2 over V1). */
function pictureAt(e: Edl, t: number) {
  const vis = e.clips.filter((c) => (c.lane === 'V2' || c.lane === 'V1') && c.src && !e.lanes.find((l) => l.id === c.lane)?.hidden && t >= c.start && t < clipEnd(c));
  const c = vis.find((x) => x.lane === 'V2' && !/\.(png|jpe?g|webp)$/i.test(x.src!)) ?? vis.find((x) => x.lane === 'V1');
  return c ? { clip: c, src: c.src!, srcT: srcAt(c, t) } : null;
}

/** Search each main-picture source once, map hits to timeline time, optionally snap to sound. */
async function visualMoments(e: Edl, event: string, snap: boolean, vision: NonNullable<ReturnType<typeof visionProvider>>): Promise<Moment[]> {
  const pics = e.clips.filter((c) => c.lane === 'V1' && c.src && !/\.(png|jpe?g|webp)$/i.test(c.src));
  const out: Moment[] = [];
  for (const src of [...new Set(pics.map((c) => c.src!))]) {
    const file = mediaPath(src);
    const events = await findEventsCached(vision, file, event, vision.name === 'gemini');
    let times = events.map((ev) => ev.t);
    let snapped = times.map(() => false);
    if (snap && times.length) {
      const s = await snapToSound(file, times).catch(() => times.map((t) => ({ t, snapped: false })));
      times = s.map((x) => x.t);
      snapped = s.map((x) => x.snapped);
    }
    events.forEach((ev, i) => {
      const st = times[i];
      for (const c of pics.filter((p) => p.src === src)) {
        const a = c.in ?? 0;
        if (st >= a && st < a + srcSpan(c)) {
          out.push({
            t: +tlAt(c, st).toFixed(3),
            label: `${ev.description}${snapped[i] ? ' · on the sound' : ''}`,
            confidence: ev.confidence,
            thumb: { src, t: st },
          });
        }
      }
    });
  }
  out.sort((a, b) => a.t - b.t);
  return out.filter((m, i) => i === 0 || m.t - out[i - 1].t > 0.15);
}

/** Boxes of the target around each moment → tracks in output-frame space (and outline masks with the vision pack). */
async function locateTracks(
  e: Edl,
  moments: Moment[],
  object: string,
  off: number,
  span: number,
  vision: NonNullable<ReturnType<typeof visionProvider>>,
  opts: { masks: boolean },
) {
  const step = 0.2;
  const frames: { m: number; rel: number; file: string; t: number; clip: Clip }[] = [];
  moments.forEach((m, mi) => {
    const n = Math.min(6, Math.max(1, Math.round((span - off) / step) + 1));
    for (let k = 0; k < n; k++) {
      const rel = +(off + (k * (span - off)) / Math.max(1, n - 1)).toFixed(3);
      const p = pictureAt(e, m.t + rel);
      if (p) frames.push({ m: mi, rel, file: mediaPath(p.src), t: p.srcT, clip: p.clip });
    }
    m.thumb ??= (() => {
      const p = pictureAt(e, m.t);
      return p ? { src: p.src, t: p.srcT } : undefined;
    })();
  });
  const found = await vision.locate(frames.map((f) => ({ file: f.file, t: f.t })), object);
  const usePack = await packReady();
  const dims = new Map<string, { w: number; h: number }>();
  const dimsOf = async (file: string) => {
    if (!dims.has(file)) {
      const p = await probe(file);
      dims.set(file, { w: p.width, h: p.height });
    }
    return dims.get(file)!;
  };
  const out = { w: e.width, h: e.height };

  for (const [mi, m] of moments.entries()) {
    const fr = frames.map((f, i) => ({ f, boxes: found[i] ?? [] })).filter((x) => x.f.m === mi);
    const firstHit = fr.find((x) => x.boxes.length);
    if (!firstHit) {
      m.track = [];
      continue;
    }
    const { clip, file } = firstHit.f;
    const src = await dimsOf(file);
    const punch = clip.punchIn ?? 1;
    const conv = (b: Region) => srcToOut(b, src, out, punch);
    let srcTrack: Track = alignBoxes(fr.filter((x) => x.boxes.length).map((x) => ({ t: x.f.rel, boxes: x.boxes })));
    m.tracker = vision.name === 'gemini' ? 'Gemini keyframes' : `${vision.name} keyframes`;

    // Vision pack: follow every frame from the first sighting, and cut out the outline.
    if (usePack) {
      const startRel = firstHit.f.rel;
      const srcStart = firstHit.f.t;
      const srcEnd = srcStart + Math.max(0.2, span - startRel);
      try {
        const pt = await packTrack(file, srcStart, srcEnd, firstHit.boxes, opts.masks);
        srcTrack = pt.frames.map((k) => ({ t: +(startRel + k.t).toFixed(3), boxes: k.boxes.map(([x, y, w, h]) => ({ x, y, w, h })) }));
        m.tracker = pt.backend;
        if (pt.masks) m.mask = { base: pt.masks.base, fps: pt.fps, count: pt.masks.count, t0: startRel, aspect: src.w / src.h, punch };
      } catch (err) {
        m.tracker = `${m.tracker} (vision pack failed: ${(err as Error).message.slice(0, 80)})`;
      }
    }
    m.track = srcTrack.map((k) => ({ t: k.t, boxes: k.boxes.map(conv) }));
  }
}
