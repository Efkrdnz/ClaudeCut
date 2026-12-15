/**
 * What the AI editor gets told about the edit beyond the picture clips: what's already on the other tracks,
 * the video plan the sequence was built from, and a transcript that fits the budget around where the editor is.
 */
import { clipEnd, type Clip, type Edl } from '../../shared/edl';
import { sectionLength, type VideoPlan } from '../../shared/plan';

const t1 = (s: number) => s.toFixed(1);
const q = (s: string, n = 60) => `“${s.replace(/\s+/g, ' ').trim().slice(0, n)}${s.length > n ? '…' : ''}”`;

function describeLayer(c: Clip): string | null {
  const at = `${t1(c.start)}–${t1(clipEnd(c))} s`;
  if (c.lane === 'G1') {
    const mg = (c as Clip & { mg?: { name?: string; template?: string; params?: Record<string, string> } }).mg;
    const words = Object.values(mg?.params ?? {}).filter((v) => v && !/^(#[0-9a-f]{3,8}|rgba?\(.*)$/i.test(v)).slice(0, 3);
    return `graphic ${at}: ${mg?.name ?? mg?.template ?? c.name ?? 'graphic'}${words.length ? ` (${words.map((w) => q(w, 40)).join(', ')})` : ''}`;
  }
  if (c.lane === 'T2') return `title ${at}: ${q(c.text ?? c.name ?? '')}`;
  if (c.lane === 'X1' && c.fx) {
    const f = c.fx as Record<string, unknown> & { type: string };
    const what =
      f.type === 'text' ? `text ${q(String(f.text ?? ''), 40)}`
      : f.type === 'sticker' ? `sticker${f.label ? ` ${q(String(f.label), 12)}` : ''}`
      : f.type === 'vfx' ? `${f.kind} effect`
      : f.type === 'adjust' ? 'colour adjustment layer'
      : f.type;
    return `${what} ${at}`;
  }
  if (c.lane === 'A1' || c.lane === 'A2' || c.lane === 'A3') {
    const kind = { A1: 'voice', A2: 'music', A3: 'sound' }[c.lane];
    return `${kind} ${at}${c.name ? `: ${q(c.name, 40)}` : ''}${c.muted ? ' (muted)' : ''}${c.gain ? ` ${c.gain > 0 ? '+' : ''}${c.gain} dB` : ''}`;
  }
  return null;
}

/** Everything on the timeline that isn't a picture clip, compact; similar neighbours are grouped. */
export function layersContext(e: Edl, max = 45): string {
  const caps = e.clips.filter((c) => c.lane === 'T1');
  const lines: string[] = [];
  if (caps.length) lines.push(`captions: ${caps.length} caption clip(s), ${t1(Math.min(...caps.map((c) => c.start)))}–${t1(Math.max(...caps.map(clipEnd)))} s`);
  const rest = e.clips
    .filter((c) => ['G1', 'T2', 'X1', 'A1', 'A2', 'A3'].includes(c.lane))
    .sort((a, b) => a.start - b.start)
    .map(describeLayer)
    .filter((x): x is string => !!x);
  // "sticker 3.0–3.8 s" ×12 → one line with the count and the span
  const groups = new Map<string, string[]>();
  for (const l of rest) {
    const key = l.replace(/ \d+\.\d–\d+\.\d s/, '');
    groups.set(key, [...(groups.get(key) ?? []), l]);
  }
  for (const [key, ls] of groups) {
    if (ls.length < 4) lines.push(...ls);
    else {
      const times = ls.map((l) => l.match(/(\d+\.\d)–/)?.[1]).filter(Boolean);
      lines.push(`${key} ×${ls.length}, at ${times.slice(0, 12).join(', ')}${times.length > 12 ? ', …' : ''} s`);
    }
  }
  if (!lines.length) return 'Nothing yet besides the picture clips.';
  const out = lines.slice(0, max).map((l) => `  - ${l}`);
  if (lines.length > max) out.push(`  - … and ${lines.length - max} more`);
  return out.join('\n');
}

/** The script this sequence was built from: sections with their times, voice-over and on-screen text. */
export function planContext(p: VideoPlan | null): string {
  if (!p?.sections?.length) return '';
  let t = 0;
  const lines = [`- Built from the video plan “${p.title}”${p.analysis?.one_liner ? ` (${p.analysis.one_liner})` : ''}. Its script, by section (planned times; the editor may have moved things since):`];
  for (const s of p.sections.slice(0, 20)) {
    const len = sectionLength(p, s);
    const bits = [`  - ${t1(t)}–${t1(t + len)} s **${s.heading}**`];
    if (s.vo?.trim()) bits.push(`VO ${q(s.vo, 220)}`);
    if (s.onscreen?.trim()) bits.push(`on screen ${q(s.onscreen, 60)}`);
    const shots = s.shots.map((id) => p.shots?.find((x) => x.id === id)?.title).filter(Boolean);
    if (shots.length) bits.push(`shots: ${shots.slice(0, 5).join('; ')}`);
    lines.push(bits.join(' · '));
    t += len;
  }
  return `${lines.join('\n')}\n`;
}

interface W {
  w: string;
  start: number;
}

/**
 * The transcript as timestamped lines within `budget` characters. When it doesn't fit, the start of the video
 * and the stretch around the playhead are kept (where "here" and "this part" point), with gaps marked.
 */
export function transcriptContext(words: W[], playhead: number, budget = 9000): string {
  if (!words.length) return '';
  const fmt = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;
  const lines: { t: number; s: string }[] = [];
  for (let i = 0; i < words.length; i += 8) lines.push({ t: words[i].start, s: `[${fmt(words[i].start)}] ${words.slice(i, i + 8).map((w) => w.w).join(' ')}` });
  const all = lines.map((l) => l.s).join('\n');
  if (all.length <= budget) return all;
  const keep = new Set<number>();
  let used = 0;
  const take = (i: number) => {
    if (i < 0 || i >= lines.length || keep.has(i) || used + lines[i].s.length + 1 > budget) return false;
    keep.add(i);
    used += lines[i].s.length + 1;
    return true;
  };
  // a quarter for the opening, the rest outwards from the playhead
  for (let i = 0; used < budget * 0.25 && i < lines.length; i++) take(i);
  let at = lines.findIndex((l) => l.t > playhead);
  at = at < 0 ? lines.length - 1 : Math.max(0, at - 1);
  for (let d = 0; d < lines.length; d++) {
    const a = take(at + d);
    const b = take(at - d);
    if (!a && !b && at + d >= lines.length && at - d < 0) break;
    if (used > budget - 60) break;
  }
  const out: string[] = [];
  let gap = false;
  lines.forEach((l, i) => {
    if (keep.has(i)) {
      out.push(l.s);
      gap = false;
    } else if (!gap) {
      out.push('  … (left out) …');
      gap = true;
    }
  });
  return out.join('\n');
}
