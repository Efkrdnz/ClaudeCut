/**
 * AI edit commands: words on the timeline (for phrase triggers) + Claude's plan + the moments.
 * The editor reviews the moments and applies the plan as one undoable step.
 */
import fs from 'node:fs';
import path from 'node:path';
import { db } from '../db';
import { readResource } from '../config';
import { claudeJson, promptParts } from '../ai/claude';
import { layersContext, planContext, transcriptContext } from './context';
import type { VideoPlan } from '../../shared/plan';
import { geminiAvailable, uploadVideo } from '../ai/gemini';
import { transcribe, whisperAvailable } from '../transcribe';
import { mediaPath } from '../media/paths';
import { SFX_NAMES } from '../media/sfx';
import { rowToAsset } from '../routes/assets';
import { clipEnd, edlDuration, isPicture, KEY_DEFAULT, OVERLAY_LANES, spd, srcAt, srcSpan, tlAt, type Edl } from '../../shared/edl';
import { detectKeyColor } from '../media/keycolor';
import { detectBorders } from '../media/borders';
import { cutTimes, resolveTrigger, scopeTargets, type EditPlan, type Moment } from '../../shared/fxbuild';
import type { TWord } from '../../shared/align';
import { alignBoxes, frameMap, regionToFrame, type Track } from '../../shared/track';
import type { Region } from '../../shared/fx';
import type { Clip } from '../../shared/edl';
import { probe } from '../media/ffmpeg';
import { peaks } from '../media/peaks';
import type { SourceInfo } from '../../shared/cleanup';
import { packReady, packTrack } from '../vision/pack';
import { designTransition } from '../ai/transitions';
import { designGraphic } from '../ai/graphics';
import { MG_TEMPLATES } from '../../shared/mgTemplates';
import type { Mg } from '../../shared/mg';
import { savePreset } from '../routes/presets';
import { TRANS_STYLES } from '../../shared/transitions';
import { audioAnalysis } from '../media/audio';
import type { AudioAnalysis } from '../../shared/beats';
import { findEventsCached, snapToSound, visionProvider } from '../vision';
import type { JobCtx } from '../jobs';
import { historyText, type ChatTurn } from './history';
export type { ChatTurn };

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
  /** A saved recipe: run this plan again instead of asking Claude. */
  plan?: EditPlan;
  /** Earlier turns of the chat, oldest first. */
  history?: ChatTurn[];
  /** The sequence being edited (for its project's media and video plan). */
  timelineId?: string;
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
  const pics = inp.edl.clips.filter((c) => isPicture(c.lane) && c.src).sort((a, b) => a.start - b.start);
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
      c.key ? 'green screen removed' : '',
      c.blend && c.blend !== 'normal' ? `blend ${c.blend}` : '',
      c.ramp?.length ? 'speed curve' : c.speed && c.speed !== 1 ? `${c.speed}×` : '',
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
  // Green / blue screen: the colour detected per clip (or the one asked for)
  for (const a of plan.actions.filter((x) => x.type === 'key')) {
    const pics = e.clips.filter((c) => (c.lane === 'V2' || OVERLAY_LANES.includes(c.lane as (typeof OVERLAY_LANES)[number]) || c.lane === 'V1') && c.src && !/\.(png|jpe?g|webp|gif)$/i.test(c.src));
    const sel = pics.filter((c) => inp.selectedIds?.includes(c.id));
    const under = pics.filter((c) => c.lane !== 'V1' && inp.playhead >= c.start && inp.playhead < clipEnd(c));
    const targets = a.scope === 'all' ? pics : sel.length ? sel : under.length ? under : [];
    let n = 0;
    for (const c of targets) {
      ctx.step(`Looking for the screen colour in ${path.basename(c.src!)}`, 0.6);
      const color = a.color && /^#[0-9a-f]{6}$/i.test(a.color) ? a.color : await detectKeyColor(mediaPath(c.src!), srcAt(c, c.start + c.duration / 2)).catch(() => null);
      if (!color) continue;
      patch(c.id, { key: { ...KEY_DEFAULT, color, similarity: a.similarity ?? KEY_DEFAULT.similarity, spill: a.spill ?? KEY_DEFAULT.spill } });
      n++;
    }
    plan.notes.push(n ? `Green screen removed on ${n} clip${n === 1 ? '' : 's'}. Tune it in Inspector → Green screen (Similarity if bits remain, Spill for green edges).` : 'Didn’t find a green or blue screen on the clips to change (select the clip, or put the playhead on it).');
  }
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

export interface CommandResult {
  plan: EditPlan;
  moments: Moment[];
  wordsSource: string;
  cleanup?: { sources: Record<string, SourceInfo> };
  patches?: ClipPatch[];
  /** Beat grid of the music the moments came from (so the editor can switch between every beat / bar / half beat). */
  beatGrid?: { beats: number[]; downbeats: number[]; bpm: number | null } | null;
}

export async function runCommand(inp: CommandInput, ctx: JobCtx): Promise<CommandResult> {
  ctx.step('Reading what’s said on the timeline', 0.1);
  const { words, source } = await timelineWords(inp.edl);
  const duration = edlDuration(inp.edl);
  const vision = visionProvider();
  const tracks = await audioTracks(inp.edl, ctx);
  ctx.step('Looking at where you are', 0.25);
  const where = inp.plan ? '' : await playheadContext(inp, vision);
  const graphicPresets = (db.prepare("SELECT id, name, data_json FROM presets WHERE kind='graphic' ORDER BY created_at DESC LIMIT 40").all() as any[]).map((r) => ({ id: r.id as string, name: r.name as string, data: JSON.parse(r.data_json) as { mg: Mg; duration: number } }));
  const transPresets = (db.prepare("SELECT id, name, data_json FROM presets WHERE kind='transition' ORDER BY created_at DESC LIMIT 40").all() as any[]).map((r) => ({ id: r.id as string, name: r.name as string, data: JSON.parse(r.data_json) }));
  const tl = inp.timelineId ? (db.prepare('SELECT project_id FROM timelines WHERE id=?').get(inp.timelineId) as { project_id: string | null } | undefined) : undefined;
  const project = tl?.project_id ?? null;
  // this project's media (and the shared built-ins), not every project's
  const inProject = project ? ' AND (project_id = ? OR project_id IS NULL)' : '';
  const assetsOf = (kind: string, n: number) => (db.prepare(`SELECT * FROM assets WHERE kind='${kind}'${inProject} ORDER BY rowid DESC LIMIT ${n}`).all(...(project ? [project] : [])) as any[]).map(rowToAsset);
  const images = assetsOf('image', 60);
  const overlays = assetsOf('overlay', 40);
  const plans = project ? (db.prepare('SELECT plan_json FROM plans WHERE project_id=?').all(project) as { plan_json: string }[]) : [];
  const videoPlan = plans.map((r) => JSON.parse(r.plan_json) as VideoPlan).find((p) => p.timelineId === inp.timelineId) ?? null;
  const transcript = transcriptContext(words, inp.playhead);

  const parts = promptParts(readResource('prompts/edit-command.md'), {
    HISTORY: historyText(inp.history),
    COMMAND: inp.command.replace(/"/g, '“'),
    DURATION: duration.toFixed(1),
    W: inp.edl.width,
    H: inp.edl.height,
    PLAYHEAD: inp.playhead.toFixed(2),
    SELECTION: inp.selection ? ` Selected clip: ${inp.selection.start.toFixed(2)}–${inp.selection.end.toFixed(2)} s.` : '',
    MARKERS: inp.edl.markers.length ? inp.edl.markers.map((m) => `${m.t.toFixed(2)} s${m.label ? ` (${m.label})` : ''}`).join(', ') : 'none',
    TRANSCRIPT_NOTE: words.length ? `${words.length} words (${source})` : 'none available (no transcriber set up, or no speech)',
    TRANSCRIPT: transcript || '(none)',
    IMAGES: images.length ? images.map((a) => `${a.id} = "${a.name}"`).join(', ') : 'none (use an emoji)',
    SFX: SFX_NAMES.join(', '),
    CLIPS: await clipsContext(inp),
    WHERE: where,
    AUDIO: audioSummary(tracks, duration),
    LAYERS: layersContext(inp.edl),
    PLAN: planContext(videoPlan),
    OVERLAYS: overlays.length ? overlays.map((a) => `${a.id} = "${a.name}"${a.note ? ` (${a.note})` : ''}${a.duration ? `, ${a.duration.toFixed(1)} s` : ', image'}`).join('; ') : 'none imported',
    GRAPHICS: [
      ...graphicPresets.map((p) => `"${p.name}" (saved; settings: ${Object.keys(p.data.mg.params ?? {}).join(', ') || 'none'})`),
      ...MG_TEMPLATES.map((t) => `"${t.name}" (${t.hint}; settings: ${Object.keys(t.mg.params ?? {}).join(', ') || 'none'})`),
    ].join('; '),
    TRANS_PRESETS: [...transPresets.map((p) => `"${p.name}" (saved)`), ...TRANS_STYLES.map((t) => `"${t.def.name}"`)].join(', '),
    VISION: vision ? 'ON: you can use `visual` triggers and `target_object`' : 'OFF (no Gemini key): use markers for visual moments and needs_region for on-screen targets',
  });

  ctx.step(inp.plan ? 'Running the recipe' : 'Claude is planning the edit', 0.35);
  const plan: EditPlan = inp.plan ? structuredClone(inp.plan) : await claudeJson<EditPlan>({
    task: 'edit-command',
    tier: 'smart',
    timeoutMs: 4 * 60_000,
    system: parts.system,
    prompt: parts.prompt,
    schema: JSON.parse(readResource('schemas/edit-command.json')),
    validate: (p: EditPlan) => {
      if (p.ask) return p.reply?.trim() ? null : 'Say something in `reply`.';
      if (p.operation?.type === 'cleanup') return null;
      if (!p.actions?.length) return 'The plan has no actions.';
      if (p.trigger.kind === 'phrase' && !p.trigger.phrase?.trim()) return 'A phrase trigger needs the phrase.';
      if (p.trigger.kind === 'visual' && !p.trigger.event?.trim()) return 'A visual trigger needs the event description.';
      return null;
    },
  });
  plan.notes ??= [];
  plan.actions ??= [];
  if (inp.plan) plan.notes = [];
  // just talking: nothing to work out
  if (plan.ask) return { plan: { ...plan, actions: [], operation: undefined }, moments: [], wordsSource: source };

  // Transitions: saved / ready-made ones by name, new ones designed by Claude (and saved when asked)
  for (const a of plan.actions.filter((x) => x.type === 'transition')) {
    if (a.custom) continue; // a recipe that already carries its transition
    const want = (a.preset_name ?? '').trim().toLowerCase();
    if (want) {
      const p = transPresets.find((x) => x.name.toLowerCase() === want) ?? transPresets.find((x) => x.name.toLowerCase().includes(want) || want.includes(x.name.toLowerCase()));
      const st = TRANS_STYLES.find((x) => x.def.name.toLowerCase() === want || x.id === want) ?? TRANS_STYLES.find((x) => x.def.name.toLowerCase().includes(want));
      if (p) {
        a.custom = p.data.def;
        a.duration ??= p.data.duration;
        a.preset = p.id;
      } else if (st) a.custom = st.def;
      else if (!a.design) plan.notes.push(`No transition called “${a.preset_name}”; used ${a.transition || 'a dissolve'}.`);
    }
    if (!a.custom && a.design?.trim()) {
      ctx.step('Designing the transition', 0.45);
      const t = await designTransition(a.design);
      a.custom = t.def;
      a.duration ??= t.duration;
      plan.notes.push(`New transition “${t.def.name}”: ${t.explanation}`);
    }
    if (a.custom && a.save_as?.trim() && !a.preset) {
      a.custom = { ...a.custom, name: a.save_as.trim().slice(0, 40) };
      const saved = savePreset('transition', a.save_as.trim(), { def: a.custom, duration: a.duration ?? 0.5 }, 'ai');
      a.preset = saved.id;
      plan.notes.push(`Saved as “${saved.name}” in your transitions.`);
    }
  }

  // Graphics: templates and saved ones by name, new ones designed by Claude (and saved when asked)
  for (const a of plan.actions.filter((x) => x.type === 'graphic')) {
    if (a.mg) continue; // a recipe that already carries its graphic
    const want = (a.preset_name ?? '').trim().toLowerCase();
    const p = want ? (graphicPresets.find((x) => x.name.toLowerCase() === want) ?? graphicPresets.find((x) => x.name.toLowerCase().includes(want))) : undefined;
    const t = want && !p ? MG_TEMPLATES.find((x) => x.name.toLowerCase() === want || x.id === want) ?? MG_TEMPLATES.find((x) => x.name.toLowerCase().includes(want)) : undefined;
    if (p) {
      a.mg = { ...p.data.mg, name: p.name };
      a.mg_duration = p.data.duration;
      a.preset = p.id;
    } else if (t) {
      a.mg = { ...t.mg, name: t.name };
      a.mg_duration = t.duration;
    } else if (a.design?.trim() || want) {
      ctx.step('Designing the graphic', 0.45);
      const g = await designGraphic(a.design?.trim() || a.preset_name!, { w: inp.edl.width, h: inp.edl.height });
      a.mg = g.mg;
      a.mg_duration = g.duration;
      plan.notes.push(`New graphic “${g.name}”: ${g.explanation}`);
    }
    // links: kicks on the music, a counter stepping at the markers (timeline times, so they hold wherever it lands)
    if (a.mg && a.beat) {
      ctx.step('Listening to the music', 0.5);
      const r = await timelineAudioEvents(inp.edl, a.beat, 0, edlDuration(inp.edl), ctx);
      if (r.times.length) a.mg = { ...a.mg, link: { ...a.mg.link, beat: { event: a.beat, type: a.beat_type ?? 'pulse', amount: 0.12, times: r.times.map((t) => +t.toFixed(3)), bpm: r.bpm } } };
      else plan.notes.push(`No ${a.beat === 'downbeat' ? 'bars' : a.beat + 's'} found in the music, so the graphic doesn't react to it.`);
    }
    if (a.mg && a.count_markers) {
      const at = inp.edl.markers.map((m) => +m.t.toFixed(3)).sort((x, y) => x - y);
      if (!at.length) plan.notes.push('There are no markers for the counter to count: press M on the timeline at each kill, then pick “+1 at each marker” in the Inspector.');
      else a.mg = { ...a.mg, layers: a.mg.layers.map((l) => (l.count ? { ...l, count: { ...l.count, at, by: l.count.by ?? 1, source: 'markers' as const } } : l)) };
    }
    if (a.mg && a.save_as?.trim() && !a.preset) {
      const saved = savePreset('graphic', a.save_as.trim(), { mg: { ...a.mg, params: { ...a.mg.params, ...a.settings }, link: undefined, layers: a.mg.layers.map((l) => (l.count?.at ? { ...l, count: { ...l.count, at: undefined, source: undefined } } : l)) }, duration: a.duration ?? a.mg_duration ?? 4 }, 'ai');
      a.preset = saved.id;
      plan.notes.push(`Saved as “${saved.name}” in My graphics.`);
    }
  }

  if (plan.operation?.type === 'cleanup') {
    const o = plan.operation;
    const needWords = !!(o.fillers || o.speech_only || o.captions);
    const r = await cleanupSources(inp.edl, needWords, ctx);
    if (!Object.keys(r.sources).length) plan.notes.push('There is no video on the main picture lane (V1) to clean up.');
    if (needWords && r.wordsSource === 'none') plan.notes.push('No transcript (set up whisper.cpp or a Gemini key), so filler words, speech-only and captions are off. Silence cutting from the waveform still works.');
    return { plan, moments: [], wordsSource: r.wordsSource, cleanup: { sources: r.sources } };
  }

  // Overlays: the asset's file and length (by id, or by name)
  for (const a of plan.actions.filter((x) => x.type === 'overlay')) {
    const want = (a.asset ?? '').toLowerCase();
    const o = overlays.find((x) => x.id === a.asset) ?? overlays.find((x) => x.name.toLowerCase() === want) ?? overlays.find((x) => want && x.name.toLowerCase().includes(want));
    if (o) {
      a.src = o.url;
      a.src_duration = /\.(png|jpe?g|webp|gif)$/i.test(o.url) ? 0 : (o.duration ?? 0);
      a.asset = o.name;
    } else plan.notes.push(`There's no overlay called “${a.asset}” in your media (import one as “Overlay”).`);
  }
  // Pulsing effects: lock the pulses to the music's beat (tempo and where the beats fall)
  const music = tracks.find((t) => t.kind === 'music' && t.a.bpm) ?? tracks.find((t) => t.a.bpm && t.a.beatConfidence >= 0.35);
  if (music?.a.bpm) {
    const beats = onTimeline(music.clip, music.a.beats);
    for (const a of plan.actions)
      if (a.type === 'effect' && a.anim === 'pulse' && beats.length) {
        const per = a.rate ?? music.a.bpm / 60;
        // keep the editor's multiple of the beat (every beat, every other, twice per beat)
        const mult = Math.max(0.25, Math.round((per / (music.a.bpm / 60)) * 4) / 4);
        a.rate = +((music.a.bpm / 60) * mult).toFixed(4);
        a.beat_at = beats[0];
      }
  }
  ctx.step('Finding the moments', 0.5);
  // A highlight always sits on the target.
  for (const a of plan.actions) if (a.type === 'highlight') a.at_region = true;
  let beatGrid: CommandResult['beatGrid'] = null;
  let samples: Sample[] | null = null;
  let moments: Moment[] = resolveTrigger(plan.trigger, { words, markers: inp.edl.markers.map((m) => ({ t: m.t, label: m.label })), playhead: inp.playhead, selection: inp.selection, duration, cuts: cutTimes(inp.edl) });

  if (plan.trigger.kind === 'visual') {
    if (!vision) {
      plan.notes.push('Visual search needs a Gemini API key. For now, drop markers (M) at each moment and say “at the markers”.');
    } else {
      ctx.step('Watching the footage for the moments', 0.55);
      moments = await visualMoments(inp.edl, plan.trigger.event!, !!plan.trigger.snap_to_sound, vision);
      if (!moments.length) plan.notes.push(`Didn’t see “${plan.trigger.event}” happen. Try describing it differently, or drop markers (M).`);
    }
  }

  if (plan.trigger.kind === 'audio') {
    const r = audioMoments(tracks, plan.trigger, duration);
    moments = r.moments;
    beatGrid = r.grid;
    plan.notes.push(...r.notes);
  }

  const object = (plan.target_object || plan.trigger.event || '').trim();
  const masks = plan.actions.some((a) => a.at_region && (a.type === 'flash' || a.type === 'highlight'));
  if (plan.trigger.kind === 'visible') {
    if (!object) plan.notes.push('Say what to look for (e.g. “highlight the cow”).');
    else if (!vision) {
      plan.notes.push('Seeing what’s on screen needs a Gemini API key (Settings → AI). For now, drag a box around it and pick the times yourself.');
      plan.needs_region = true;
      plan.region_prompt ||= `Drag a box around the ${object}`;
    } else {
      const within = plan.trigger.within ?? 'all';
      const range: [number, number] =
        within === 'clip' && inp.selection
          ? [inp.selection.start, inp.selection.end]
          : within === 'from_playhead'
            ? [inp.playhead, duration]
            : within === 'range'
              ? [Math.max(0, plan.trigger.from ?? 0), Math.min(duration, plan.trigger.to ?? duration)]
              : [0, duration];
      const r = await visibleMoments(inp.edl, object, range[0], range[1], vision, ctx);
      moments = r.moments;
      samples = r.samples;
      if (!moments.length) plan.notes.push(`Didn’t see “${object}” between ${fmt(range[0])} and ${fmt(range[1])}. Try describing it differently.`);
    }
  }

  // Locate the target object around each moment so effects can sit on / follow it.
  const wantsTarget = plan.actions.some((a) => a.at_region);
  if (wantsTarget && object && vision && moments.length) {
    ctx.step(`Following “${object}”`, 0.8);
    if (samples) {
      const usePack = await packReady();
      for (const [i, m] of moments.entries()) {
        ctx.step(`Following “${object}” (${i + 1}/${moments.length})`, 0.8 + (0.15 * i) / moments.length);
        await momentTrack(inp.edl, m, 0, m.dur ?? 1, samples, vision, { masks, usePack });
      }
    } else {
      const off = Math.min(0, ...plan.actions.filter((a) => a.at_region).map((a) => a.offset ?? 0));
      const span = Math.max(0.6, ...plan.actions.filter((a) => a.at_region).map((a) => (a.offset ?? 0) + (a.duration ?? (a.type === 'highlight' ? 1.5 : 1))));
      await locateTracks(inp.edl, moments.slice(0, 30), object, off, span, vision, { masks });
    }
    const missed = moments.slice(0, 40).filter((m) => !m.track?.some((k) => k.boxes.length)).length;
    if (missed) plan.notes.push(`Couldn’t find “${object}” at ${missed} moment(s); ${plan.actions.some((a) => a.type === 'highlight') ? 'those get no highlight' : 'those fall back to a drawn region or the whole frame'}.`);
    const failed = moments.find((m) => m.tracker?.includes('failed'));
    if (failed) plan.notes.push(`The vision pack couldn’t follow it frame by frame (${failed.tracker}), so this follows the sightings only.`);
    else if (masks && moments.some((m) => m.track?.length) && !moments.some((m) => m.mask))
      plan.notes.push(await packReady() ? 'Follows the box the vision pack tracked.' : 'Without the vision pack this follows a box around it. Install the vision pack (Settings → Vision) to outline its real shape.');
    plan.needs_region = missed > 0 && plan.needs_region;
  } else if (wantsTarget && object && !vision) {
    plan.needs_region = true;
    plan.region_prompt ||= `Drag a box around the ${object}`;
  }

  if (plan.trigger.kind === 'phrase' && !words.length) plan.notes.push('There is no transcript for this timeline, so the phrase can’t be found. Set up whisper.cpp or Gemini, or drop markers (M) and say “at the markers”.');
  else if (plan.trigger.kind === 'phrase' && !moments.length) plan.notes.push(`“${plan.trigger.phrase}” wasn’t found in what’s said. Try different wording, or drop markers (M).`);
  if (plan.trigger.kind === 'markers' && !moments.length) plan.notes.push('No markers yet: play the video and press M at each moment, then press “Find again”.');
  const patches = plan.actions.some((a) => a.type === 'crop' || a.type === 'adjust' || a.type === 'key') ? await resolvePatches(plan, inp, moments, ctx) : [];
  return { plan, moments, wordsSource: source, patches, beatGrid };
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

// ── seeing the target object ─────────────────────────────────────────────────

/** One look at the picture: where the target is (source fractions) at timeline time `tl`. */
interface Sample {
  tl: number;
  clip: Clip;
  file: string;
  srcT: number;
  boxes: Region[];
}

/** Ask the vision model where `object` is at each timeline time (skipping times with no picture). */
async function lookAt(e: Edl, times: number[], object: string, vision: NonNullable<ReturnType<typeof visionProvider>>): Promise<Sample[]> {
  const pics = times.map((tl) => ({ tl, p: pictureAt(e, tl) })).filter((x): x is { tl: number; p: NonNullable<ReturnType<typeof pictureAt>> } => !!x.p);
  const still = (src: string) => /\.(png|jpe?g|webp|gif)$/i.test(src);
  const found = await vision.locate(
    pics.map((x) => ({ file: mediaPath(x.p.src), t: still(x.p.src) ? 0 : x.p.srcT })),
    object,
  );
  return pics.map((x, i) => ({ tl: x.tl, clip: x.p.clip, file: mediaPath(x.p.src), srcT: x.p.srcT, boxes: found[i] ?? [] }));
}

const dimsByFile = new Map<string, Promise<{ w: number; h: number }>>();
const fileDims = (file: string) => {
  let p = dimsByFile.get(file);
  if (!p) {
    p = probe(file).then((r) => ({ w: r.width, h: r.height }));
    dimsByFile.set(file, p);
    p.catch(() => dimsByFile.delete(file));
  }
  return p;
};

/**
 * Track of the target over [m.t + a, m.t + b] from the samples (sightings and "not there" checks), in output-frame
 * space. With the vision pack, every frame is followed (re-locked at each sighting) and the shape cut out.
 */
async function momentTrack(e: Edl, m: Moment, a: number, b: number, samples: Sample[], vision: { name: string }, opts: { masks: boolean; usePack: boolean }) {
  const out = { w: e.width, h: e.height };
  const near = samples.filter((s) => s.tl >= m.t + a - 0.6 && s.tl <= m.t + b + 0.6).sort((x, y) => x.tl - y.tl);
  const first = near.find((s) => s.boxes.length && s.tl >= m.t + a - 0.3 && s.tl <= m.t + b + 0.3);
  if (!first) {
    m.track = [];
    return;
  }
  // Keyframes straight from the sightings (each mapped through its clip's framing)
  const keys: Track = [];
  for (const s of near) {
    const d = await fileDims(s.file);
    const fm = frameMap(s.clip, s.tl - s.clip.start, d, out);
    keys.push({ t: +(s.tl - m.t).toFixed(3), boxes: s.boxes.map((r) => regionToFrame(r, fm, d, out)).filter((r): r is Region => !!r) });
  }
  m.track = alignBoxes(keys);
  m.tracker = vision.name === 'gemini' ? 'Gemini sightings' : `${vision.name} sightings`;
  if (!opts.usePack) return;

  // Vision pack: frame by frame within the clip of the first sighting
  const clip = first.clip;
  const segA = Math.max(clip.start, m.t + a);
  const segB = Math.min(clipEnd(clip), m.t + b);
  if (segB - segA < 0.1) return;
  const sp = spd(clip);
  const srcStart = srcAt(clip, segA);
  const srcEnd = srcAt(clip, segB);
  // smooth for short stretches (30 fps), lighter for long ones (at most ~900 frames)
  const fps = Math.max(4, Math.min(30, Math.floor(900 / Math.max(0.1, srcEnd - srcStart))));
  const d = await fileDims(first.file);
  const n = Math.floor((srcEnd - srcStart) * fps + 1e-6) + 1;
  const frac = (fm: ReturnType<typeof frameMap>) => {
    const [ma, mb, tx, mc, md, ty] = fm.m;
    return [(ma * d.w) / out.w, (mb * d.h) / out.w, tx / out.w, (mc * d.w) / out.h, (md * d.h) / out.h, ty / out.h].map((v) => +v.toFixed(6));
  };
  const ms: number[][] = [];
  for (let k = 0; k < n; k++) ms.push(frac(frameMap(clip, segA - clip.start + k / fps / sp, d, out)));
  const still = ms.every((x) => x.every((v, q) => Math.abs(v - ms[0][q]) < 1e-6));
  const fm0 = frameMap(clip, segA - clip.start, d, out);
  try {
    const pt = await packTrack(
      first.file,
      srcStart,
      srcEnd,
      {
        keys: near.filter((s) => s.clip.id === clip.id).map((s) => ({ t: +(s.srcT - srcStart).toFixed(3), boxes: s.boxes })),
        map: { out: [out.w, out.h], crop: [fm0.crop.x0 / d.w, fm0.crop.y0 / d.h, fm0.crop.x1 / d.w, fm0.crop.y1 / d.h], m: still ? [ms[0]] : ms },
      },
      opts.masks,
      fps,
    );
    const rel0 = segA - m.t;
    m.track = pt.frames.map((k) => ({ t: +(rel0 + k.t / sp).toFixed(3), boxes: k.boxes.map(([x, y, w, h]) => ({ x, y, w, h })) }));
    m.tracker = pt.backend;
    if (pt.masks) m.mask = { base: pt.masks.base, fps: pt.fps * sp, count: pt.masks.count, t0: +rel0.toFixed(3), aspect: out.w / out.h, punch: 1, space: 'out', edges: pt.masks.edges };
  } catch (err) {
    m.tracker = `${m.tracker} (vision pack failed: ${(err as Error).message.slice(0, 80)})`;
  }
}

/** Boxes of the target around each moment → tracks in output-frame space (and shapes with the vision pack). */
async function locateTracks(
  e: Edl,
  moments: Moment[],
  object: string,
  off: number,
  span: number,
  vision: NonNullable<ReturnType<typeof visionProvider>>,
  opts: { masks: boolean },
) {
  const times: number[] = [];
  for (const m of moments) {
    const a = m.t + off;
    const b = m.t + (m.dur ?? span);
    const n = Math.min(12, Math.max(2, Math.round((b - a) / 0.3) + 1));
    for (let k = 0; k < n; k++) times.push(+(a + (k * (b - a)) / (n - 1)).toFixed(3));
    m.thumb ??= (() => {
      const p = pictureAt(e, m.t);
      return p ? { src: p.src, t: p.srcT } : undefined;
    })();
  }
  const samples = await lookAt(e, times, object, vision);
  const usePack = await packReady();
  for (const m of moments) await momentTrack(e, m, off, m.dur ?? span, samples, vision, { masks: opts.masks, usePack });
}

/**
 * While the target is on screen: look at the footage (coarse, then every 0.5 s around sightings) and turn the
 * stretches where it's visible into moments with a duration, one per clip it's in.
 */
async function visibleMoments(
  e: Edl,
  object: string,
  a: number,
  b: number,
  vision: NonNullable<ReturnType<typeof visionProvider>>,
  ctx: JobCtx,
): Promise<{ moments: Moment[]; samples: Sample[] }> {
  const span = Math.max(0.1, b - a);
  const s0 = Math.max(0.5, Math.min(5, span / 120));
  const coarse: number[] = [];
  for (let t = a; t <= b + 1e-6; t += s0) coarse.push(+t.toFixed(3));
  ctx.step(`Looking for “${object}” (${coarse.length} frames)`, 0.6);
  let samples = await lookAt(e, coarse, object, vision);
  if (s0 > 0.5 + 1e-6) {
    // fill in every 0.5 s wherever it was seen (to find where it comes and goes)
    const extra = new Set<number>();
    samples.forEach((s, i) => {
      if (!s.boxes.length) return;
      const from = samples[i - 1]?.tl ?? s.tl;
      const to = samples[i + 1]?.tl ?? s.tl;
      for (let t = from + 0.5; t < to - 0.25; t += 0.5) if (Math.abs(t - s.tl) > 0.2) extra.add(+t.toFixed(3));
    });
    let more = [...extra].sort((x, y) => x - y);
    if (more.length > 240) more = more.filter((_, i) => i % Math.ceil(more.length / 240) === 0);
    if (more.length) {
      ctx.step(`Following “${object}” (${more.length} more frames)`, 0.7);
      samples = [...samples, ...(await lookAt(e, more, object, vision))].sort((x, y) => x.tl - y.tl);
    }
  }
  // stretches of sightings (one missed look in between doesn't end a stretch)
  const runs: [number, number][] = [];
  let i = 0;
  while (i < samples.length) {
    if (!samples[i].boxes.length) {
      i++;
      continue;
    }
    let j = i;
    while (j + 1 < samples.length && (samples[j + 1].boxes.length || (samples[j + 2]?.boxes.length && samples[j + 2].tl - samples[j].tl <= 1.6))) j++;
    while (!samples[j].boxes.length) j--;
    const half = (k: number, dir: -1 | 1) => {
      const o = samples[k + dir];
      return o ? Math.min(0.5, Math.abs(o.tl - samples[k].tl) / 2) : 0.25;
    };
    runs.push([Math.max(a, samples[i].tl - half(i, -1)), Math.min(b, samples[j].tl + half(j, 1))]);
    i = j + 1;
  }
  // one moment per clip a stretch passes through
  const moments: Moment[] = [];
  for (const [ra, rb] of runs) {
    const cuts = [ra, ...e.clips.filter((c) => (c.lane === 'V1' || c.lane === 'V2') && c.src && c.start > ra && c.start < rb).map((c) => c.start), rb].sort((x, y) => x - y);
    for (let k = 0; k + 1 < cuts.length; k++) {
      const t0 = cuts[k];
      const t1 = cuts[k + 1];
      if (t1 - t0 < 0.2) continue;
      const p = pictureAt(e, (t0 + t1) / 2);
      moments.push({ t: +t0.toFixed(3), dur: +(t1 - t0).toFixed(3), label: `on screen ${fmt(t0)}–${fmt(t1)}`, thumb: p ? { src: p.src, t: srcAt(p.clip, Math.min(t1, t0 + 0.3)) } : undefined });
    }
  }
  return { moments: moments.slice(0, 40), samples };
}

// ── where the editor is ──────────────────────────────────────────────────────

/** What's under the playhead (and what's on screen there, when vision is on). */
async function playheadContext(inp: CommandInput, vision: ReturnType<typeof visionProvider>): Promise<string> {
  const e = inp.edl;
  const p = pictureAt(e, inp.playhead);
  const bits: string[] = [];
  if (p) {
    const pics = e.clips.filter((c) => (c.lane === 'V1' || c.lane === 'V2') && c.src).sort((x, y) => x.start - y.start);
    const files = [...new Set(pics.map((c) => c.src!))];
    bits.push(
      `The playhead is in the ${p.clip.lane} clip ${fmt(p.clip.start)}–${fmt(clipEnd(p.clip))} (video #${files.indexOf(p.src) + 1}${p.clip.name ? ` "${p.clip.name}"` : ''}, ${fmt(p.srcT)} into that recording).`,
    );
    if (vision?.describe) {
      const d = await vision.describe(mediaPath(p.src), p.srcT).catch(() => '');
      if (d) bits.push(`On screen at the playhead: ${d}`);
    }
  } else bits.push('There is no picture under the playhead.');
  return bits.join('\n- ');
}

// ── what the audio does ──────────────────────────────────────────────────────

interface AudioTrack {
  clip: Clip;
  kind: 'music' | 'voice' | 'video';
  a: AudioAnalysis;
}

/** Audible clips and their analysis (music lane, voice lane, video sound without a separate voice). */
/** Beats / bars / hits / drops of the timeline's music (else its video sound) between from and to, in timeline seconds. */
export async function timelineAudioEvents(e: Edl, event: 'beat' | 'downbeat' | 'hit' | 'drop', from: number, to: number, ctx?: JobCtx) {
  const tracks = await audioTracks(e, ctx);
  const r = audioMoments(tracks, { kind: 'audio', audio_event: event === 'hit' ? 'onset' : event, from, to } as EditPlan['trigger'], edlDuration(e));
  return { times: r.moments.map((m) => m.t), bpm: r.grid?.bpm ?? null, notes: r.notes };
}

async function audioTracks(e: Edl, ctx?: JobCtx): Promise<AudioTrack[]> {
  const mutedLanes = new Set(e.lanes.filter((l) => l.muted).map((l) => l.id));
  const clips = e.clips
    .filter((c) => c.src && !c.muted && !mutedLanes.has(c.lane) && !/\.(png|jpe?g|webp|gif)$/i.test(c.src))
    .filter((c) => c.lane === 'A2' || c.lane === 'A1' || ((c.lane === 'V1' || c.lane === 'V2') && !e.clips.some((x) => x.lane === 'A1' && x.linkId && x.linkId === c.linkId)))
    .sort((x, y) => (x.lane === 'A2' ? -1 : 0) - (y.lane === 'A2' ? -1 : 0) || x.start - y.start)
    .slice(0, 24);
  const out: AudioTrack[] = [];
  for (const c of clips) {
    const file = mediaPath(c.src!);
    if (!fs.existsSync(file)) continue;
    ctx?.step(`Listening to ${path.basename(file)}`, 0.2);
    const a = await audioAnalysis(file).catch(() => null);
    if (a) out.push({ clip: c, kind: c.lane === 'A2' ? 'music' : c.lane === 'A1' ? 'voice' : 'video', a });
  }
  return out;
}

/** Source-time events of a clip → timeline times inside the clip. */
const onTimeline = (c: Clip, ts: number[]) => {
  const a = c.in ?? 0;
  const b = a + srcSpan(c);
  return ts.filter((s) => s >= a - 1e-3 && s < b - 1e-3).map((s) => +tlAt(c, s).toFixed(3));
};

function audioSummary(tracks: AudioTrack[], duration: number): string {
  if (!tracks.length) return 'No audio on the timeline.';
  const lines: string[] = [];
  const list = (ts: number[], n = 12) => ts.slice(0, n).map((t) => t.toFixed(2)).join(', ') + (ts.length > n ? ', …' : '');
  for (const t of tracks.slice(0, 10)) {
    const c = t.clip;
    const name = path.basename(c.src!);
    const kind = t.kind === 'music' ? 'Music' : t.kind === 'voice' ? 'Voice' : 'Video sound';
    const beats = onTimeline(c, t.a.beats);
    const bars = onTimeline(c, t.a.downbeats);
    const hits = t.a.onsets.filter((o) => o.s >= 0.5);
    const hitsTl = onTimeline(c, hits.map((o) => o.t));
    const drops = onTimeline(c, t.a.drops);
    const parts = [`${kind} (${c.lane}) "${name}" ${fmt(c.start)}–${fmt(clipEnd(c))}`];
    if (t.a.bpm && beats.length >= 4 && t.kind !== 'voice')
      parts.push(`${t.a.bpm} BPM (${t.a.beatConfidence >= 0.35 ? 'steady beat' : 'loose beat'}), ${beats.length} beats here, first beats at ${list(beats, 6)} s; bars start at ${list(bars, 8)} s`);
    else parts.push('no steady beat');
    parts.push(`${hitsTl.length} hard sound hits${hitsTl.length ? ` (first at ${list(hitsTl, 8)} s)` : ''}`);
    if (drops.length) parts.push(`gets much louder (drop) at ${list(drops)} s`);
    lines.push(`- ${parts.join('; ')}.`);
  }
  // loudness of the mix, one value per second
  const secs = Math.min(600, Math.ceil(duration));
  const step = duration > 600 ? duration / 600 : 1;
  const pow = new Float64Array(secs);
  for (const t of tracks) {
    const c = t.clip;
    const g = Math.pow(10, (c.gain ?? 0) / 10);
    for (let k = 0; k < secs; k++) {
      const tl = k * step + step / 2;
      if (tl < c.start || tl >= clipEnd(c)) continue;
      const db = t.a.loud.db[Math.floor(srcAt(c, tl) * t.a.loud.rate)];
      if (db != null) pow[k] += Math.pow(10, db / 10) * g;
    }
  }
  const dbs = [...pow].map((p) => Math.round(Math.max(-60, 10 * Math.log10(p + 1e-9))));
  lines.push(`- Loudness of the whole mix in dB, one value per ${step === 1 ? 'second' : `${step.toFixed(1)} s`} from 0 s (−60 = silent, −10 = very loud): ${dbs.join(' ')}`);
  return lines.join('\n');
}

/** Moments from the sound: beats, bars, hits or drops of the chosen track(s). */
function audioMoments(tracks: AudioTrack[], trig: EditPlan['trigger'], duration: number): { moments: Moment[]; grid: { beats: number[]; downbeats: number[]; bpm: number | null } | null; notes: string[] } {
  const notes: string[] = [];
  const want = trig.source ?? 'any';
  let pick = tracks.filter((t) => (want === 'any' ? true : t.kind === want));
  if (want === 'any') {
    const music = tracks.filter((t) => t.kind === 'music');
    pick = music.length ? music : tracks.filter((t) => t.kind === 'video').length ? tracks.filter((t) => t.kind === 'video') : tracks;
  }
  if (!pick.length) {
    notes.push(want === 'music' ? 'There’s no music on the Music lane (A2) to take the beat from.' : 'There’s no audio to listen to.');
    return { moments: [], grid: null, notes };
  }
  const ev = trig.audio_event ?? 'beat';
  const from = trig.from ?? 0;
  const to = trig.to ?? duration;
  const beats: number[] = [];
  const downbeats: number[] = [];
  let bpm: number | null = null;
  const raw: { t: number; label: string }[] = [];
  for (const t of pick) {
    const c = t.clip;
    const bt = onTimeline(c, t.a.beats);
    const db = onTimeline(c, t.a.downbeats);
    beats.push(...bt);
    downbeats.push(...db);
    bpm ??= t.a.bpm;
    if (ev === 'beat') bt.forEach((x, i) => raw.push({ t: x, label: `beat ${i + 1}` }));
    else if (ev === 'downbeat') db.forEach((x, i) => raw.push({ t: x, label: `bar ${i + 1}` }));
    else if (ev === 'drop') onTimeline(c, t.a.drops).forEach((x) => raw.push({ t: x, label: 'drop' }));
    else {
      const min = trig.min_strength ?? 0.35;
      for (const o of t.a.onsets) if (o.s >= min) for (const x of onTimeline(c, [o.t])) raw.push({ t: x, label: `hit ${Math.round(o.s * 100)}%` });
    }
    if ((ev === 'beat' || ev === 'downbeat') && !t.a.bpm) notes.push(`No steady beat in “${path.basename(c.src!)}”.`);
  }
  raw.sort((x, y) => x.t - y.t);
  let ms = raw.filter((m) => m.t >= from - 1e-3 && m.t <= to + 1e-3);
  const every = trig.every ?? 1;
  if (every >= 2) ms = ms.filter((_, i) => i % Math.round(every) === 0);
  else if (every > 0 && every < 1 && (ev === 'beat' || ev === 'downbeat')) {
    const half: typeof ms = [];
    ms.forEach((m, i) => {
      half.push(m);
      const n = ms[i + 1];
      if (n && n.t - m.t < 2.5) half.push({ t: +((m.t + n.t) / 2).toFixed(3), label: `${m.label}½` });
    });
    ms = half;
  }
  if (ms.length > 2000) {
    notes.push(`That’s ${ms.length} moments; kept the first 2000.`);
    ms = ms.slice(0, 2000);
  }
  return { moments: ms.map((m) => ({ t: m.t, label: m.label })), grid: beats.length ? { beats: [...new Set(beats)].sort((x, y) => x - y), downbeats: [...new Set(downbeats)].sort((x, y) => x - y), bpm } : null, notes };
}
