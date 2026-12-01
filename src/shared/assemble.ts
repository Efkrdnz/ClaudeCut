/**
 * AutoCut assembly (pure): chosen ranges + director decisions → EDL.
 * One planned shot becomes one or more V1 picture clips (jump cuts where fillers/pauses were
 * removed) with linked A1 voice, word captions on T1, titles on T2, b-roll or a labelled
 * placeholder on V2, SFX on A3 and ducked music on A2.
 */
import type { PlannedShot } from './types';
import { SLOT_LABEL } from './types';
import { chunkWords } from './captions';
import { emptyEdl, newId, r3, type Clip, type Decision, type Edl } from './edl';
import type { Range } from './align';

export type SfxName = 'none' | 'whoosh' | 'pop' | 'hit' | 'riser';

export interface ShotChoice {
  plan: PlannedShot;
  video: { src: string; audioSrc: string; ranges: Range[]; look?: string; correction?: Clip['correction'] } | null;
  punchIn: boolean;
  broll: { src: string; in: number; name: string; maxDuration: number | null } | null;
  title: string;
  graphic: string;
  sfx: SfxName;
}

export interface AssembleInput {
  shots: ShotChoice[];
  music: { src: string; duration: number; name: string } | null;
  captionStyle: string;
  sfxUrl: (name: Exclude<SfxName, 'none'>) => string;
  decisions: Decision[];
  mode?: Edl['mode'];
}

const PUNCH = 1.15;

export function assemble(inp: AssembleInput): Edl {
  const e = emptyEdl();
  e.captionStyle = inp.captionStyle;
  e.mode = inp.mode ?? 'reel';
  const clips: Clip[] = [];
  let t = 0;

  for (const s of inp.shots) {
    const shotStart = t;
    const p = s.plan;
    if (s.video && s.video.ranges.length) {
      s.video.ranges.forEach((r, k) => {
        const dur = r3(r.out - r.in);
        if (dur <= 0.04) return;
        const link = newId();
        // Alternate punch-in across the jump cuts of one shot so they read as deliberate.
        const punch = s.punchIn ? (k % 2 === 0 ? PUNCH : undefined) : k % 2 === 1 ? PUNCH : undefined;
        clips.push({
          id: newId(),
          lane: 'V1',
          start: r3(t),
          duration: dur,
          src: s.video!.src,
          in: r3(r.in),
          muted: true, // voice comes from A1
          punchIn: punch,
          look: s.video!.look,
          correction: s.video!.correction,
          linkId: link,
          shot: p.index,
          name: `Shot ${p.index}`,
        });
        clips.push({ id: newId(), lane: 'A1', start: r3(t), duration: dur, src: s.video!.audioSrc, in: r3(r.in), linkId: link, shot: p.index, name: `Shot ${p.index} voice` });
        // Captions: chunks of the words kept in this range. Neighbouring chunks never overlap.
        const chunks = chunkWords(r.words.map((w) => ({ w: w.w, start: t + (w.start - r.in), end: t + (w.end - r.in) })));
        let prevEnd = t;
        chunks.forEach((chunk, ci) => {
          const next = chunks[ci + 1];
          const cs = Math.max(prevEnd, chunk[0].start - 0.03);
          const ce = Math.min(t + dur, chunk[chunk.length - 1].end + 0.08, next ? next[0].start - 0.02 : Infinity);
          if (ce - cs < 0.08) return;
          prevEnd = ce;
          clips.push({
            id: newId(),
            lane: 'T1',
            start: r3(cs),
            duration: r3(ce - cs),
            words: chunk.map((w) => ({ w: w.w, start: r3(Math.max(0, w.start - cs)), end: r3(w.end - cs) })),
            shot: p.index,
          });
        });
        t += dur;
      });
    } else if (p.word_budget === 0 || !s.video) {
      // Silent beat (or a line that was never recorded): hold for the planned length on V2.
      t += Math.max(0.5, p.duration);
    }
    const shotDur = t - shotStart;
    if (shotDur <= 0) continue;

    // V2: b-roll / screen recording over the shot, or a labelled placeholder for what to capture.
    if (p.slot !== 'camera' || s.broll) {
      if (s.broll) {
        const d = s.broll.maxDuration ? Math.min(shotDur, s.broll.maxDuration - s.broll.in) : shotDur;
        if (d > 0.1) clips.push({ id: newId(), lane: 'V2', start: r3(shotStart), duration: r3(d), src: s.broll.src, in: r3(s.broll.in), muted: true, shot: p.index, name: s.broll.name });
      } else {
        clips.push({
          id: newId(),
          lane: 'V2',
          start: r3(shotStart),
          duration: r3(shotDur),
          placeholder: `${SLOT_LABEL[p.slot]}${p.visual ? `: ${p.visual.replace(/^(screen recording|b-roll|text card|product)\s*:\s*/i, '')}` : ''}`.slice(0, 120),
          shot: p.index,
          name: `Missing ${SLOT_LABEL[p.slot].toLowerCase()}`,
        });
      }
    }
    if (s.title.trim()) clips.push({ id: newId(), lane: 'T2', start: r3(shotStart), duration: r3(shotDur), text: s.title.trim(), shot: p.index });
    if (s.graphic.trim()) clips.push({ id: newId(), lane: 'G1', start: r3(shotStart), duration: r3(Math.min(shotDur, 2.5)), text: s.graphic.trim(), shot: p.index });
    if (s.sfx !== 'none' && shotStart > 0) {
      const len = { whoosh: 0.6, pop: 0.09, hit: 0.5, riser: 1.2 }[s.sfx];
      const lead = s.sfx === 'whoosh' ? 0.3 : s.sfx === 'riser' ? 1.15 : 0;
      clips.push({ id: newId(), lane: 'A3', start: r3(Math.max(0, shotStart - lead)), duration: len, src: inp.sfxUrl(s.sfx), in: 0, gain: -10, shot: p.index, name: s.sfx });
    }
  }

  // Music bed under the whole reel, looped if short, ducked under voice at export.
  if (inp.music && t > 0) {
    let m = 0;
    while (m < t - 0.05) {
      const d = Math.min(inp.music.duration, t - m);
      clips.push({ id: newId(), lane: 'A2', start: r3(m), duration: r3(d), src: inp.music.src, in: 0, gain: -16, duck: true, name: inp.music.name });
      m += d;
    }
  }

  e.clips = clips;
  e.decisions = inp.decisions;
  return e;
}
