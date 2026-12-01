/**
 * AutoCut: raw takes + script + shot list → EDL.
 *  1. transcripts per take (whisper.cpp → Gemini → prompter-timed fallback), cached
 *  2. every delivery of every line is found and scored (retakes included)        [code]
 *  3. Claude picks takes, cameras, punch-ins, b-roll, titles, SFX, music          [AI]
 *  4. fillers and long pauses are cut, everything is laid out on the lanes       [code]
 * The result is returned to the editor, which applies it as one undoable step.
 */
import { readResource } from '../config';
import { db } from '../db';
import { claudeJson, claudeStatus } from '../ai/claude';
import { geminiAvailable, uploadVideo } from '../ai/gemini';
import { transcribe, whisperAvailable } from '../transcribe';
import { mediaPath } from '../media/paths';
import { rowToTake } from '../studio/takes';
import { rowToAsset } from '../routes/assets';
import { getScript } from '../scripts/repo';
import { getSwipe } from '../swipe/repo';
import { sfxUrl } from '../media/sfx';
import type { JobCtx } from '../jobs';
import { findOccurrences, prompterTranscript, rankCandidates, spanToRanges, type Candidate, type TWord } from '../../shared/align';
import { assemble, type SfxName, type ShotChoice } from '../../shared/assemble';
import { CAPTION_STYLES } from '../../shared/captions';
import { newId, type Decision } from '../../shared/edl';
import { parseSections } from '../../shared/script';
import { ROLE_LABEL, SLOT_LABEL, type Asset, type AutoCutReport, type PlannedShot, type Take } from '../../shared/types';
import path from 'node:path';

interface DirectorShot {
  index: number;
  candidate: string | null;
  camera: number;
  punch_in: boolean;
  broll_asset: string | null;
  broll_in: number;
  title: string;
  graphic: string;
  sfx: SfxName;
}
interface Director {
  shots: DirectorShot[];
  music_asset: string | null;
  caption_style: string;
  decisions: string[];
}

export async function autoCut(timelineId: string, ctx: JobCtx, opts: { useClaude?: boolean } = {}) {
  ctx.step('Gathering takes and script', 0.03);
  const tl = db.prepare('SELECT * FROM timelines WHERE id=?').get(timelineId) as any;
  if (!tl?.session_id) throw new Error('This timeline has no filming session. Use “Film This Reel” on a script first.');
  const session = db.prepare('SELECT * FROM sessions WHERE id=?').get(tl.session_id) as any;
  const script = getScript(session.script_id);
  if (!script) throw new Error('The session’s script was deleted');
  const takeRows = db.prepare("SELECT * FROM takes WHERE session_id=? AND status='ready' ORDER BY idx").all(session.id) as any[];
  if (!takeRows.length) throw new Error('No finished takes yet. Record in the Studio first.');
  const takes: Take[] = takeRows.map(rowToTake);
  const swipe = script.swipe_id ? getSwipe(script.swipe_id) : null;
  const brand = script.brand_id ? (db.prepare('SELECT name, voice_md FROM brands WHERE id=?').get(script.brand_id) as any) : null;

  // Plan: the script's shot list, or one camera shot per "## " section of a hand-written script.
  const sections = parseSections(script.body);
  const plan: PlannedShot[] =
    script.shot_list ??
    sections
      .filter((s) => s.words > 0)
      .map((s, i) => ({ index: i + 1, role: 'setup', slot: 'camera', duration: (s.words / script.wpm) * 60, word_budget: s.words, on_screen_text: '', visual: '' }));
  const lineOf = new Map<number, string>();
  if (script.shot_list) for (const s of sections) if (s.shotIndex != null) lineOf.set(s.shotIndex, s.text);
  if (!script.shot_list) sections.filter((s) => s.words > 0).forEach((s, i) => lineOf.set(i + 1, s.text));

  // 1. Transcripts
  const words = new Map<string, TWord[]>();
  let source = '';
  for (let i = 0; i < takeRows.length; i++) {
    const r = takeRows[i];
    const take = takes[i];
    ctx.step(`Transcribing take ${take.idx}`, 0.05 + (0.35 * i) / takeRows.length);
    let tr = r.transcript_json ? JSON.parse(r.transcript_json) : null;
    if (!tr || (tr.source === 'prompter' && (whisperAvailable() || geminiAvailable()))) {
      const file = mediaPath(take.files[0].mp4!);
      if (whisperAvailable() || geminiAvailable()) {
        const up = !whisperAvailable() && geminiAvailable() ? await uploadVideo(file) : undefined;
        const t = await transcribe(file, path.dirname(file), up);
        tr = { source: t.source, words: t.words };
      } else {
        tr = { source: 'prompter', words: prompterTranscript(take.markers, lineOf, script.wpm, take.duration) };
      }
      db.prepare('UPDATE takes SET transcript_json=? WHERE id=?').run(JSON.stringify(tr), r.id);
    }
    source = tr.source;
    words.set(take.id, tr.words);
  }

  // 2. Candidates
  ctx.step('Finding every delivery of every line', 0.45);
  const cands = new Map<number, Candidate[]>();
  for (const p of plan) {
    const line = lineOf.get(p.index) ?? '';
    const found: Candidate[] = [];
    for (const take of takes) {
      const ws = words.get(take.id) ?? [];
      for (const o of findOccurrences(line, ws)) {
        found.push({
          id: '',
          shot: p.index,
          takeId: take.id,
          takeIdx: take.idx,
          score: Math.round(o.score * 100) / 100,
          from: o.from,
          to: o.to,
          start: ws[o.from].start,
          end: ws[o.to - 1].end,
          text: ws.slice(o.from, o.to).map((w) => w.w).join(' '),
        });
      }
    }
    cands.set(
      p.index,
      rankCandidates(found).map((c, n) => ({ ...c, id: `s${p.index}c${n + 1}` })),
    );
  }
  const totalDeliveries = [...cands.values()].reduce((a, c) => a + c.length, 0);

  const cameras = [...new Map(takes.flatMap((t) => t.files.map((f) => [f.cam, f.label] as const))).entries()].map(([cam, label]) => ({ cam, label }));
  const assets: Asset[] = (db.prepare("SELECT * FROM assets WHERE kind IN ('broll','screen','music','image')").all() as any[]).map(rowToAsset);

  // 3. Director
  const useClaude = opts.useClaude !== false && claudeStatus().available;
  let dir: Director;
  let directorName: 'claude' | 'rules' = 'rules';
  if (useClaude) {
    ctx.step('Claude is making the editorial calls', 0.55);
    const prompt = readResource('prompts/autocut-director.md')
      .replaceAll('{{N}}', String(plan.length))
      .replace(
        '{{PLAN}}',
        plan
          .map(
            (p) =>
              `- shot ${p.index}: ${ROLE_LABEL[p.role]}, ${SLOT_LABEL[p.slot]}, target ${p.duration.toFixed(1)} s` +
              `${p.on_screen_text ? `, on-screen "${p.on_screen_text}"` : ''}${p.visual ? `, visual: ${p.visual}` : ''}` +
              `\n  line: "${(lineOf.get(p.index) ?? '').replace(/\s+/g, ' ').trim() || '(silent)'}"`,
          )
          .join('\n'),
      )
      .replace(
        '{{CANDIDATES}}',
        plan
          .map((p) => {
            const c = (cands.get(p.index) ?? []).slice(0, 3);
            if (!c.length) return `- shot ${p.index}: none`;
            return `- shot ${p.index}:\n${c.map((x) => `  - ${x.id}: take ${x.takeIdx}, ${x.start.toFixed(2)}–${x.end.toFixed(2)} s (${(x.end - x.start).toFixed(1)} s), score ${x.score}, said "${x.text}"`).join('\n')}`;
          })
          .join('\n'),
      )
      .replace('{{CAMERAS}}', cameras.map((c) => `- camera ${c.cam}: ${c.label}`).join('\n'))
      .replace(
        '{{ASSETS}}',
        assets.length
          ? assets.map((a) => `- ${a.id}: ${a.kind}, "${a.name}"${a.note ? ` (${a.note})` : ''}${a.duration ? `, ${a.duration.toFixed(1)} s` : ''}`).join('\n')
          : '(empty: no b-roll, screen recordings or music imported yet)',
      )
      .replace('{{BRAND}}', brand ? `${brand.name}\n${String(brand.voice_md).slice(0, 1200)}` : '(none)')
      .replace('{{CAPTION_STYLES}}', CAPTION_STYLES.map((s) => `"${s.id}" (${s.label})`).join(', '));
    const candIds = new Set([...cands.values()].flat().map((c) => c.id));
    const assetIds = new Set(assets.map((a) => a.id));
    const camIds = new Set(cameras.map((c) => c.cam));
    dir = await claudeJson<Director>({
      task: 'autocut-director',
      tier: 'smart',
      timeoutMs: 6 * 60_000,
      system: 'You are a senior short-form video editor. You answer only with the structured edit decisions.',
      prompt,
      schema: JSON.parse(readResource('schemas/autocut-director.json')),
      validate: (r: Director) => {
        if (r.shots?.length !== plan.length) return `Expected ${plan.length} shots, got ${r.shots?.length ?? 0}.`;
        for (let i = 0; i < plan.length; i++) {
          const s = r.shots[i];
          if (s.index !== plan[i].index) return `shots[${i}].index should be ${plan[i].index}.`;
          if (s.candidate && (!candIds.has(s.candidate) || !s.candidate.startsWith(`s${s.index}c`))) return `Shot ${s.index}: unknown candidate ${s.candidate}.`;
          if (s.broll_asset && !assetIds.has(s.broll_asset)) return `Shot ${s.index}: unknown asset ${s.broll_asset}.`;
          if (!camIds.has(s.camera)) return `Shot ${s.index}: camera ${s.camera} does not exist.`;
        }
        if (r.music_asset && !assets.some((a) => a.id === r.music_asset && a.kind === 'music')) return `music_asset ${r.music_asset} is not a music asset.`;
        return null;
      },
    });
    directorName = 'claude';
  } else {
    dir = rulesDirector(plan, cands, cameras.map((c) => c.cam), assets);
  }

  // 4. Assembly
  ctx.step('Cutting and laying out the lanes', 0.9);
  let fillers = 0;
  let removed = 0;
  const usedTakes = new Set<string>();
  const missing: number[] = [];
  const choices: ShotChoice[] = plan.map((p, i) => {
    const d = dir.shots[i];
    const c = d.candidate ? (cands.get(p.index) ?? []).find((x) => x.id === d.candidate) : undefined;
    let video: ShotChoice['video'] = null;
    if (c) {
      const take = takes.find((t) => t.id === c.takeId)!;
      usedTakes.add(take.id);
      const file = take.files.find((f) => f.cam === d.camera) ?? take.files[0];
      const camCfg = (take.settings.cameras ?? []).find((x) => x.cam === file.cam);
      const span = spanToRanges((words.get(take.id) ?? []).slice(c.from, c.to));
      fillers += span.fillers;
      removed += span.removed;
      video = { src: file.mp4!, audioSrc: file.mp4!, ranges: span.ranges, look: camCfg?.look, correction: camCfg?.correction };
    } else if (p.word_budget > 0) missing.push(p.index);
    const a = d.broll_asset ? assets.find((x) => x.id === d.broll_asset) : undefined;
    return {
      plan: p,
      video,
      punchIn: d.punch_in,
      broll: a ? { src: a.url, in: Math.max(0, d.broll_in || 0), name: a.name, maxDuration: a.kind === 'image' ? null : a.duration } : null,
      title: d.title ?? '',
      graphic: d.graphic ?? '',
      sfx: d.sfx ?? 'none',
    };
  });
  const music = dir.music_asset ? assets.find((a) => a.id === dir.music_asset) : undefined;
  const now = new Date().toISOString();
  const decisions: Decision[] = dir.decisions.map((s) => ({ id: newId(), by: directorName === 'claude' ? 'claude' : 'autocut', summary: s, clipIds: [], at: now }));
  const edl = assemble({
    shots: choices,
    music: music ? { src: music.url, duration: music.duration ?? 60, name: music.name } : null,
    captionStyle: CAPTION_STYLES.some((s) => s.id === dir.caption_style) ? dir.caption_style : 'bold-gold',
    sfxUrl: (n) => sfxUrl(n),
    decisions,
  });
  const duration = edl.clips.reduce((m, c) => Math.max(m, c.start + c.duration), 0);
  const report: AutoCutReport = {
    shots: plan.length,
    duration: Math.round(duration * 10) / 10,
    targetDuration: swipe?.stats?.duration ?? (plan.reduce((a, p) => a + p.duration, 0) || null),
    takesUsed: usedTakes.size,
    retakesDropped: Math.max(0, totalDeliveries - choices.filter((c) => c.video).length),
    fillersRemoved: fillers,
    silenceRemoved: Math.round(removed * 10) / 10,
    transcriptSource: source,
    director: directorName,
    missingShots: missing,
    placeholders: edl.clips.filter((c) => c.placeholder).length,
  };
  edl.decisions.unshift({
    id: newId(),
    by: 'autocut',
    summary:
      `AutoCut: ${report.shots} shots, ${report.duration} s${report.targetDuration ? ` (format runs ${Math.round(report.targetDuration)} s)` : ''}. ` +
      `Used ${report.takesUsed} take(s), dropped ${report.retakesDropped} other deliveries, removed ${report.fillersRemoved} filler(s) and ${report.silenceRemoved} s of pauses.` +
      (report.missingShots.length ? ` Not recorded: shot ${report.missingShots.join(', ')}.` : '') +
      (report.placeholders ? ` ${report.placeholders} b-roll slot(s) still to fill.` : '') +
      (source === 'prompter' ? ' No transcriber is set up, so cuts follow the prompter’s shot markers (not word-accurate).' : ''),
    clipIds: [],
    at: now,
  });
  return { edl, report };
}

/** Deterministic director for when Claude isn't available. */
function rulesDirector(plan: PlannedShot[], cands: Map<number, Candidate[]>, cams: number[], assets: Asset[]): Director {
  const unused = { screen: assets.filter((a) => a.kind === 'screen'), broll: assets.filter((a) => a.kind === 'broll') };
  let camTurn = 0;
  let talk = 0;
  return {
    shots: plan.map((p, i) => {
      const c = cands.get(p.index)?.[0];
      const pool = p.slot === 'screen_recording' ? unused.screen : p.slot === 'broll' ? unused.broll : [];
      const a = pool.shift();
      if (p.slot === 'camera') talk++;
      const prev = plan[i - 1];
      return {
        index: p.index,
        candidate: c?.id ?? null,
        camera: cams[(p.role !== prev?.role ? camTurn++ : camTurn) % cams.length] ?? 1,
        punch_in: cams.length === 1 && p.slot === 'camera' && talk % 2 === 0,
        broll_asset: a?.id ?? null,
        broll_in: 0,
        title: p.on_screen_text ?? '',
        graphic: '',
        sfx: i === 0 ? 'none' : p.slot !== 'camera' && p.slot !== 'text_card' ? 'whoosh' : p.on_screen_text ? 'pop' : 'none',
      };
    }),
    music_asset: assets.find((a) => a.kind === 'music')?.id ?? null,
    caption_style: 'bold-gold',
    decisions: ['Rules-based edit (Claude was not available): best-scoring take per line, latest on ties.'],
  };
}
