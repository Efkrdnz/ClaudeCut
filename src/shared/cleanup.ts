/**
 * Clean-up for any footage: cut dead air, filler words, or everything that isn't speech, from the
 * main video (linked V1 picture + A1 sound), then ripple the rest of the timeline to match.
 * Optional captions from the words. Pure: (EDL, per-source words/peaks, options) → (EDL, report).
 */
import { FILLERS, norm, type TWord } from './align';
import { chunkWords } from './captions';
import { clipEnd, newId, r3, type Clip, type Edl } from './edl';

export interface CleanupOptions {
  silences: boolean; // cut stretches where the audio is quiet (keeps game/music action)
  fillers: boolean; // cut um / uh / erm …
  speechOnly: boolean; // talking-head style: keep only speech, cut every pause > maxPause
  maxPause: number; // seconds of quiet/pause to keep before cutting
  captions: boolean; // add word captions on T1
}
export const DEFAULT_CLEANUP: CleanupOptions = { silences: true, fillers: true, speechOnly: false, maxPause: 0.7, captions: false };

export interface SourceInfo {
  words: TWord[]; // source time
  peaks: { rate: number; peaks: number[] } | null; // 0..1 per 1/rate s
}

export interface CleanupReport {
  before: number;
  after: number;
  cuts: number;
  fillers: number;
  silences: number;
  captions: number;
}

type Iv = [number, number];

const merge = (ivs: Iv[]): Iv[] => {
  const s = [...ivs].filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
  const out: Iv[] = [];
  for (const iv of s) {
    const last = out[out.length - 1];
    if (last && iv[0] <= last[1] + 1e-6) last[1] = Math.max(last[1], iv[1]);
    else out.push([...iv]);
  }
  return out;
};

/** Quiet stretches (source time) longer than minLen, from waveform peaks. */
export function quietSpans(peaks: { rate: number; peaks: number[] }, minLen: number, threshold?: number): Iv[] {
  const p = peaks.peaks;
  if (!p.length) return [];
  // Adaptive threshold: well under the typical loud level, never below a noise floor.
  const sorted = [...p].sort((a, b) => a - b);
  const loud = sorted[Math.floor(sorted.length * 0.9)] ?? 0;
  const th = threshold ?? Math.max(0.015, Math.min(0.08, loud * 0.12));
  const out: Iv[] = [];
  let start = -1;
  for (let i = 0; i <= p.length; i++) {
    const q = i < p.length && p[i] < th;
    if (q && start < 0) start = i;
    if (!q && start >= 0) {
      const a = start / peaks.rate;
      const b = i / peaks.rate;
      if (b - a >= minLen) out.push([a, b]);
      start = -1;
    }
  }
  return out;
}

/** Source intervals to remove inside [a, b]. Keeps `keep/2` s of breath at each edge of a gap. */
function cutsFor(src: SourceInfo, a: number, b: number, o: CleanupOptions) {
  const keep = 0.18;
  const cuts: Iv[] = [];
  let fillers = 0;
  let silences = 0;
  const words = src.words.filter((w) => w.end > a && w.start < b);
  if (o.fillers) {
    for (const w of words) {
      if (FILLERS.has(norm(w.w))) {
        cuts.push([w.start - 0.03, w.end + 0.03]);
        fillers++;
      }
    }
  }
  if (o.speechOnly && words.length) {
    const spoken = words.filter((w) => !FILLERS.has(norm(w.w)));
    const edges = [a, ...spoken.flatMap((w) => [w.start, w.end]), b];
    for (let i = 0; i < edges.length; i += 2) {
      const gs = edges[i];
      const ge = edges[i + 1];
      if (ge - gs > o.maxPause) {
        cuts.push([gs + (i === 0 ? 0 : keep / 2), ge - (i + 1 === edges.length - 1 ? 0 : keep / 2)]);
        silences++;
      }
    }
  }
  if (o.silences && src.peaks) {
    for (const [qs, qe] of quietSpans(src.peaks, o.maxPause)) {
      const s = Math.max(a, qs);
      const e = Math.min(b, qe);
      if (e - s > o.maxPause) {
        cuts.push([s === a ? s : s + keep / 2, e === b ? e : e - keep / 2]);
        silences++;
      }
    }
  }
  return { cuts: merge(cuts.map(([x, y]) => [Math.max(a, x), Math.min(b, y)] as Iv)), fillers, silences };
}

export function cleanupEdl(e: Edl, sources: Map<string, SourceInfo>, o: CleanupOptions): { edl: Edl; report: CleanupReport } {
  const before = e.clips.reduce((m, c) => Math.max(m, clipEnd(c)), 0);
  const mains = e.clips.filter((c) => c.lane === 'V1' && c.src && sources.has(c.src)).sort((x, y) => x.start - y.start);
  // Timeline intervals removed (for rippling everything else).
  const removed: Iv[] = [];
  const replaced = new Set<string>();
  const newClips: Clip[] = [];
  let fillers = 0;
  let silences = 0;
  let cuts = 0;

  for (const v of mains) {
    const partner = e.clips.find((c) => c.lane === 'A1' && v.linkId && c.linkId === v.linkId);
    const a = v.in ?? 0;
    const b = a + v.duration;
    const r = cutsFor(sources.get(v.src!)!, a, b, o);
    fillers += r.fillers;
    silences += r.silences;
    if (!r.cuts.length) continue;
    replaced.add(v.id);
    if (partner) replaced.add(partner.id);
    // keep = [a,b] minus cuts
    const keep: Iv[] = [];
    let cur = a;
    for (const [cs, ce] of r.cuts) {
      if (cs > cur) keep.push([cur, cs]);
      cur = Math.max(cur, ce);
    }
    if (b > cur) keep.push([cur, b]);
    for (const [cs, ce] of r.cuts) removed.push([v.start + (cs - a), v.start + (ce - a)]);
    for (const [ks, ke] of keep) {
      if (ke - ks < 0.08) continue;
      const link = newId();
      const start = v.start + (ks - a);
      newClips.push({ ...v, id: newId(), start: r3(start), in: r3(ks), duration: r3(ke - ks), linkId: link });
      if (partner) newClips.push({ ...partner, id: newId(), start: r3(start), in: r3(ks + ((partner.in ?? 0) - a)), duration: r3(ke - ks), linkId: link });
      cuts++;
    }
    cuts--; // n pieces = n-1 cuts
  }

  const gone = merge(removed);
  /** Timeline time after removing the cut intervals; null if t falls inside one. */
  const mapT = (t: number): number | null => {
    let shift = 0;
    for (const [s, en] of gone) {
      if (t >= en - 1e-6) shift += en - s;
      else if (t > s + 1e-6) return null;
    }
    return t - shift;
  };
  const shifted = (c: Clip): Clip | null => {
    const s = mapT(c.start);
    const en = mapT(clipEnd(c));
    if (s != null && en != null) return en - s > 0.04 ? { ...c, start: r3(s), duration: r3(en - s) } : null;
    // Partly inside a cut: keep it at the nearest surviving time with its own length.
    const near = s ?? (en != null ? Math.max(0, en - c.duration) : null);
    return near != null ? { ...c, start: r3(near) } : null;
  };

  const kept: Clip[] = [];
  for (const c of e.clips) {
    if (replaced.has(c.id)) continue;
    if (c.lane === 'T1' && o.captions) continue; // regenerated below
    const m = shifted(c);
    if (m) kept.push(m);
  }
  const clips = [...kept, ...newClips.map((c) => ({ ...c, start: r3(mapT(c.start) ?? c.start) }))];

  // Captions from the words that survived, on the new timing
  let captions = 0;
  if (o.captions) {
    const words: TWord[] = [];
    for (const c of clips.filter((x) => x.lane === 'V1' && x.src && sources.has(x.src))) {
      const a = c.in ?? 0;
      for (const w of sources.get(c.src!)!.words) {
        if (w.start >= a && w.start < a + c.duration && !(o.fillers && FILLERS.has(norm(w.w)))) words.push({ w: w.w, start: c.start + (w.start - a), end: Math.min(clipEnd(c), c.start + (w.end - a)) });
      }
    }
    words.sort((x, y) => x.start - y.start);
    const chunks = chunkWords(words);
    chunks.forEach((ch, i) => {
      const next = chunks[i + 1];
      const cs = ch[0].start - 0.03;
      const ce = Math.min(ch[ch.length - 1].end + 0.08, next ? next[0].start - 0.02 : Infinity);
      if (ce - cs < 0.08) return;
      clips.push({ id: newId(), lane: 'T1', start: r3(Math.max(0, cs)), duration: r3(ce - cs), words: ch.map((w) => ({ w: w.w, start: r3(w.start - cs), end: r3(w.end - cs) })) });
      captions++;
    });
  }

  const edl = { ...e, clips, markers: e.markers.map((m) => ({ ...m, t: mapT(m.t) ?? m.t })) };
  const after = clips.reduce((m, c) => Math.max(m, clipEnd(c)), 0);
  return { edl, report: { before: r3(before), after: r3(after), cuts: Math.max(0, cuts), fillers, silences, captions } };
}
