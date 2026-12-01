/**
 * Script ↔ transcript alignment for AutoCut (pure, deterministic).
 *
 * For each script line we find every place it was said across all takes (retakes included),
 * score each occurrence, and turn the chosen one into source ranges with fillers and long pauses
 * cut out. Claude then chooses between the top candidates.
 */

export interface TWord {
  w: string;
  start: number;
  end: number;
}

export interface Candidate {
  id: string; // "s{shot}c{n}"
  shot: number;
  takeId: string;
  takeIdx: number;
  score: number; // 0..1 word-sequence similarity to the script line
  from: number; // index of first word in the take transcript
  to: number; // index after the last word
  start: number;
  end: number;
  text: string;
}

export const FILLERS = new Set(['um', 'uh', 'erm', 'er', 'ah', 'uhm', 'umm', 'hmm', 'mm', 'mhm']);

export const norm = (w: string) =>
  w
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9']/g, '')
    .replace(/^'+|'+$/g, '');

export const tokens = (text: string) => text.split(/\s+/).map(norm).filter(Boolean);

/** Longest common subsequence length of two token arrays. */
export function lcs(a: string[], b: string[]): number {
  if (!a.length || !b.length) return 0;
  let prev = new Array(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    const cur = new Array(b.length + 1).fill(0);
    for (let j = 1; j <= b.length; j++) cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
    prev = cur;
  }
  return prev[b.length];
}

/**
 * Every occurrence of `line` in a take's words, best-first, non-overlapping.
 * Score = LCS / max(len(line), len(window)) on filler-free tokens.
 */
export function findOccurrences(line: string, words: TWord[], minScore = 0.55): { from: number; to: number; score: number }[] {
  const S = tokens(line);
  const n = S.length;
  if (!n) return [];
  const T = words.map((w) => norm(w.w));
  const heads = new Set(S.slice(0, Math.min(3, n)));
  const found: { from: number; to: number; score: number }[] = [];
  const minL = Math.max(1, Math.floor(n * 0.6));
  const maxL = Math.ceil(n * 1.5) + 2;
  for (let i = 0; i < T.length; i++) {
    if (!heads.has(T[i])) continue;
    let best = { from: i, to: i, score: 0 };
    for (let L = minL; L <= maxL && i + L <= T.length; L++) {
      const win = T.slice(i, i + L).filter((t) => t && !FILLERS.has(t));
      const sc = lcs(S, win) / Math.max(n, win.length);
      // prefer the shorter window on ties so trailing words of the next line aren't swallowed
      if (sc > best.score + 1e-9) best = { from: i, to: i + L, score: sc };
    }
    if (best.score >= minScore) found.push(best);
  }
  // Non-maximum suppression: keep the best of overlapping windows.
  found.sort((a, b) => b.score - a.score || b.from - a.from);
  const kept: typeof found = [];
  for (const f of found) if (!kept.some((k) => f.from < k.to && k.from < f.to)) kept.push(f);
  return kept;
}

/** Best-first; on near-ties the later take/occurrence wins (people re-do a line until it's right). */
export function rankCandidates(c: Candidate[]): Candidate[] {
  return [...c].sort((a, b) => {
    if (Math.abs(a.score - b.score) > 0.05) return b.score - a.score;
    if (a.takeIdx !== b.takeIdx) return b.takeIdx - a.takeIdx;
    return b.start - a.start;
  });
}

export interface Range {
  in: number;
  out: number;
  words: TWord[]; // source-time words kept in this range
}

/**
 * Turn a word span into source ranges: fillers removed, pauses longer than `maxPause` closed up.
 * Pads the edges slightly so consonants aren't clipped.
 */
export function spanToRanges(words: TWord[], opts: { padIn?: number; padOut?: number; maxPause?: number; keepPause?: number } = {}) {
  const padIn = opts.padIn ?? 0.08;
  const padOut = opts.padOut ?? 0.14;
  const maxPause = opts.maxPause ?? 0.55;
  const keep = opts.keepPause ?? 0.18;
  const kept = words.filter((w) => !FILLERS.has(norm(w.w)) && norm(w.w));
  const fillers = words.length - kept.length;
  const ranges: Range[] = [];
  let removed = 0;
  let cur: Range | null = null;
  for (const w of kept) {
    if (!cur) {
      cur = { in: Math.max(0, w.start - padIn), out: w.end + padOut, words: [w] };
      continue;
    }
    const prev: TWord = cur.words[cur.words.length - 1];
    const gap = w.start - prev.end;
    // A filler between them also forces a cut.
    const fillerBetween = words.some((x) => x.start >= prev.end - 1e-3 && x.end <= w.start + 1e-3 && FILLERS.has(norm(x.w)));
    if (gap > maxPause || (fillerBetween && gap > 0.12)) {
      cur.out = Math.min(cur.out, prev.end + keep / 2);
      ranges.push(cur);
      removed += Math.max(0, w.start - keep / 2 - cur.out);
      cur = { in: Math.max(prev.end, w.start - keep / 2), out: w.end + padOut, words: [w] };
    } else {
      cur.out = w.end + padOut;
      cur.words.push(w);
    }
  }
  if (cur) ranges.push(cur);
  return { ranges, fillers, removed };
}

/**
 * No transcript (no whisper/Gemini): place the script's words on the take using the prompter's
 * shot markers and the script's speaking rate. Good enough to cut by shot; not word-accurate.
 */
export function prompterTranscript(
  markers: { t: number; shot?: number; kind: string }[],
  sections: Map<number, string>,
  wpm: number,
  takeDuration: number,
): TWord[] {
  const shotMarks = markers.filter((m) => m.kind === 'shot' && m.shot != null).sort((a, b) => a.t - b.t);
  const out: TWord[] = [];
  const per = 60 / wpm;
  shotMarks.forEach((m, i) => {
    const text = sections.get(m.shot!) ?? '';
    const ws = text.split(/\s+/).filter(Boolean);
    const until = shotMarks[i + 1]?.t ?? takeDuration;
    const step = ws.length ? Math.min(per, (until - m.t) / ws.length) : per;
    ws.forEach((w, k) => out.push({ w, start: m.t + k * step, end: m.t + (k + 1) * step - 0.02 }));
  });
  return out;
}
