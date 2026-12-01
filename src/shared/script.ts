import type { PlannedShot, Shot, Slot, ShotType } from './types';
import { countWords } from './stats';

/** Section heading written for each planned shot: "## Shot 3 · Setup · Screen recording · 3.2 s · ~8 words" */
export const SECTION_RE = /^##\s+(?:Shot\s+(\d+)\b)?.*$/gm;

export interface Section {
  heading: string;
  shotIndex: number | null;
  text: string;
  words: number;
}

/** Split a script body into sections (markdown "## " headings). Text before the first heading is its own untitled section. */
export function parseSections(body: string): Section[] {
  const out: Section[] = [];
  const lines = body.split(/\r?\n/);
  let cur: Section | null = null;
  const flush = () => {
    if (cur) {
      cur.text = cur.text.trim();
      cur.words = spokenWords(cur.text);
      if (cur.heading || cur.text) out.push(cur);
    }
  };
  for (const line of lines) {
    const m = line.match(/^##\s+(.*)$/);
    if (m) {
      flush();
      const n = m[1].match(/^Shot\s+(\d+)\b/i);
      cur = { heading: m[1].trim(), shotIndex: n ? Number(n[1]) : null, text: '', words: 0 };
    } else {
      cur ??= { heading: '', shotIndex: null, text: '', words: 0 };
      cur.text += line + '\n';
    }
  }
  flush();
  return out;
}

/** Words that will actually be spoken: excludes headings, "> " direction lines and [bracketed] cues. */
export function spokenWords(body: string): number {
  const spoken = body
    .split(/\r?\n/)
    .filter((l) => !/^\s*(##|>)/.test(l))
    .join(' ')
    .replace(/\[[^\]]*\]/g, ' ');
  return countWords(spoken);
}

export function sectionCount(body: string): number {
  return (body.match(/^##\s+/gm) ?? []).length;
}

/** "0:22" */
export function readTime(words: number, wpm: number): string {
  const s = wpm > 0 ? Math.round((words / wpm) * 60) : 0;
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function slotForType(t: ShotType): Slot {
  if (t === 'screen_recording' || t === 'broll' || t === 'text_card' || t === 'product') return t;
  return 'camera';
}

/**
 * Word budget per shot. When the swipe has a transcript, each shot gets exactly as many words as
 * the original said in that shot (silent shots stay silent), so the local pacing is kept.
 * Without a transcript: duration × speaking rate (default 2.6 words/s).
 */
export function planShots(shots: Shot[], wordsPerSec: number): PlannedShot[] {
  const rate = wordsPerSec > 0 ? wordsPerSec : 2.6;
  const anySpeech = shots.some((s) => s.words.trim());
  return shots.map((s) => ({
    index: s.index,
    role: s.role,
    slot: slotForType(s.type),
    duration: s.duration,
    word_budget: anySpeech ? countWords(s.words) : Math.round(s.duration * rate),
    on_screen_text: s.onscreen_text,
    visual: s.notes,
  }));
}

/** "Shot list: 21 shots, Camera on you, Screen recording, B-roll" */
export function shotListSummary(plan: PlannedShot[], label: Record<Slot, string>): string {
  const kinds = [...new Set(plan.map((p) => label[p.slot]))];
  return `Shot list: ${plan.length} shots${kinds.length ? ', ' + kinds.join(', ') : ''}`;
}

export function sectionHeading(p: PlannedShot, roleLabel: string, slotLabel: string): string {
  return `## Shot ${p.index} · ${roleLabel} · ${slotLabel} · ${p.duration.toFixed(1)} s · ~${p.word_budget} words`;
}
