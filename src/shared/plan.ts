/**
 * Video plans: what a project is about (from its links), and the video to make of it: a script in
 * sections (narration + on-screen text) and a shot list to record. Recorded clips and voice-overs are
 * attached to it, and `buildPlanEdl` lays the whole thing out as a sequence.
 */
import { addClips, emptyEdl, newId, r3, type Clip, type Edl } from './edl';
import { mgParams } from './mg';
import { MG_TEMPLATES } from './mgTemplates';

export const VIDEO_KINDS = [
  { id: 'showcase', label: 'Showcase', hint: 'Every feature, one after another, with narration' },
  { id: 'trailer', label: 'Trailer', hint: 'Short and hype: the best moments, big titles, music-driven' },
  { id: 'tutorial', label: 'Tutorial', hint: 'How to get and use everything, step by step' },
  { id: 'update', label: 'Update / devlog', hint: 'What’s new, and how it was made' },
  { id: 'short', label: 'Short (9:16)', hint: 'A 30–60 s vertical reel with a hook in the first second' },
] as const;
export type VideoKind = (typeof VIDEO_KINDS)[number]['id'];
export type VoiceMode = 'tts' | 'mic' | 'none';

export interface PlanClip {
  assetId: string;
  url: string;
  name: string;
  duration: number | null;
  in?: number; // where to start in the clip
}
export interface PlanShot {
  id: string;
  n: number; // shot number (1-based, in order)
  title: string;
  what: string; // what to record
  setup: string[]; // steps / commands in game before recording
  camera: string; // angle, movement, HUD
  duration: number;
  feature: string;
  clip?: PlanClip | null;
}
export interface PlanVoice {
  assetId: string;
  url: string;
  duration: number;
  source: 'tts' | 'mic';
  text: string; // what it says (to know when the script changed)
}
export interface PlanSection {
  id: string;
  heading: string;
  vo: string; // narration
  onscreen: string; // text on screen
  graphic: string; // template id or 'none'
  shots: string[]; // shot ids
  voice?: PlanVoice | null;
}
export interface PlanFeature {
  name: string;
  what: string;
  wow: number; // 1..5: how good it looks on video
  show: string;
}
export interface PlanInput {
  links: string[];
  notes: string;
  kind: VideoKind;
  length: number; // target seconds
  voice: VoiceMode;
  ttsVoice: string;
  ttsStyle: string;
}
export interface VideoPlan {
  version: 1;
  input: PlanInput;
  sources: { url: string; kind: string; title: string; chars: number }[];
  reading: string[]; // notes from reading the links
  analysis: { name: string; one_liner: string; summary: string; audience: string; features: PlanFeature[]; hooks: string[] };
  title: string;
  title_options: string[];
  music: string;
  thumbnail: string;
  tips: string[];
  sections: PlanSection[];
  shots: PlanShot[];
  timelineId?: string | null; // the sequence built from it
}

/** Narration pace: words per second when spoken. */
export const WPS = 2.6;
export const voSeconds = (vo: string) => (vo.trim() ? vo.trim().split(/\s+/).length / WPS : 0);
export const sectionShots = (p: VideoPlan, s: PlanSection) => s.shots.map((id) => p.shots.find((x) => x.id === id)).filter((x): x is PlanShot => !!x);
/** How long a section runs: its shots, stretched to fit the narration. */
export function sectionLength(p: VideoPlan, s: PlanSection): number {
  const shots = sectionShots(p, s).reduce((a, x) => a + x.duration, 0);
  const vo = s.voice?.duration ?? voSeconds(s.vo);
  return Math.max(shots, vo ? vo + 0.5 : 0, 1);
}
export const planLength = (p: VideoPlan) => p.sections.reduce((a, s) => a + sectionLength(p, s), 0);

/** Numbers in a file name ("shot 3", "S03", "03_crafting") → the shot it's for. */
export function shotFromName(name: string, count: number): number | null {
  const ok = (n: number) => (n >= 1 && n <= count ? n : null);
  const base = name.replace(/\.[a-z0-9]{2,4}$/i, '');
  const named = base.match(/(?:^|[^a-z])(?:shot|sh|s|take|clip)[\s_#-]*0*(\d{1,3})(?!\d)/i);
  if (named) return ok(Number(named[1]));
  // a bare number, but not the date / time in a recorder's file name ("Replay_2026-12-13_18-04-11")
  if (/\d{4}[-_.]\d{2}[-_.]\d{2}|\d{1,2}[-_.:]\d{2}[-_.:]\d{2}/.test(base)) return null;
  const bare = base.match(/(?:^|[\s_-])0*(\d{1,3})(?=$|[\s_.-])/);
  return bare ? ok(Number(bare[1])) : null;
}

/** A template's text setting (the one the section's on-screen text goes into). */
function textParam(id: string): string | null {
  const t = MG_TEMPLATES.find((x) => x.id === id);
  if (!t) return null;
  const ps = mgParams(t.mg).filter((p) => !p.color);
  return (ps.find((p) => /title|text|name|label|headline|chapter/.test(p.key)) ?? ps[0])?.key ?? null;
}

/**
 * The plan as a sequence: shots in order on the main track (stretched to the narration), each section's
 * voice-over on the Voice track, the game sound under it, its title graphic and a marker. Missing shots
 * leave a gap with a card saying what to record, so timing holds while you're still recording.
 */
export function buildPlanEdl(p: VideoPlan, size: { w: number; h: number }): Edl {
  let e: Edl = { ...emptyEdl(), width: size.w, height: size.h };
  const clips: Clip[] = [];
  const markers: { t: number; label: string }[] = [];
  const narrated = p.sections.some((s) => s.voice || (p.input.voice !== 'none' && s.vo.trim()));
  let t = 0;
  for (const s of p.sections) {
    const len = sectionLength(p, s);
    const shots = sectionShots(p, s);
    const plannedShots = shots.reduce((a, x) => a + x.duration, 0) || 1;
    const k = len / plannedShots; // stretch so the shots fill the section
    markers.push({ t: r3(t), label: s.heading });
    let u = t;
    shots.forEach((sh, i) => {
      const want = i === shots.length - 1 ? t + len - u : sh.duration * k;
      const c = sh.clip;
      if (c) {
        const from = Math.max(0, c.in ?? 0);
        const avail = c.duration != null ? Math.max(0.1, c.duration - from) : want;
        const d = r3(Math.min(want, avail));
        const link = newId();
        clips.push({ id: newId(), lane: 'V1', start: r3(u), duration: d, src: c.url, in: r3(from), muted: true, linkId: link, name: `Shot ${sh.n} · ${sh.title}` } as Clip);
        clips.push({ id: newId(), lane: 'A3', start: r3(u), duration: d, src: c.url, in: r3(from), linkId: link, gain: narrated ? -14 : -4, name: `Shot ${sh.n} sound` } as Clip);
      } else {
        // what to record, where it goes
        const tpl = MG_TEMPLATES.find((x) => x.id === 'chapter') ?? MG_TEMPLATES[0];
        const key = textParam(tpl.id);
        clips.push({ id: newId(), lane: 'G1', start: r3(u), duration: r3(Math.max(0.5, want)), name: `To record: shot ${sh.n}`, mg: { ...structuredClone(tpl.mg), name: `To record: shot ${sh.n}`, params: { ...tpl.mg.params, ...(key ? { [key]: `SHOT ${sh.n}: ${sh.title}`.slice(0, 60) } : {}) } } } as Clip);
      }
      u += want;
    });
    if (s.voice) clips.push({ id: newId(), lane: 'A1', start: r3(t + 0.2), duration: r3(Math.min(s.voice.duration, len)), src: s.voice.url, in: 0, name: `VO · ${s.heading}` } as Clip);
    const key = s.graphic !== 'none' ? textParam(s.graphic) : null;
    const tpl = MG_TEMPLATES.find((x) => x.id === s.graphic);
    if (tpl && key && s.onscreen.trim())
      clips.push({ id: newId(), lane: 'G1', start: r3(t + 0.3), duration: r3(Math.min(tpl.duration, Math.max(1, len - 0.4))), name: s.heading, mg: { ...structuredClone(tpl.mg), name: tpl.name, params: { ...tpl.mg.params, [key]: s.onscreen.trim().slice(0, 80) } } } as Clip);
    t += len;
  }
  e = addClips(e, clips);
  return { ...e, markers };
}
