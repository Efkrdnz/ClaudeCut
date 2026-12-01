/**
 * Audio analysis: beats (tempo + beat grid, bars), onsets (sound hits), loudness over time and drops.
 * Pure maths on mono samples, so it runs the same on the server and in tests.
 *
 * - Onset envelope: spectral flux of the log-magnitude spectrum (1024-point FFT, hop 512).
 * - Tempo: autocorrelation of the envelope, weighted towards 120 BPM, 60–200 BPM.
 * - Beats: dynamic programming that balances strong onsets against a steady period (Ellis 2007).
 * - Bars: the beat phase (of 4) with the most low-end (kick) energy is the downbeat.
 */

export const AUDIO_VERSION = 2;

export interface AudioAnalysis {
  v: number;
  duration: number;
  bpm: number | null; // null when there's no steady beat
  beatConfidence: number; // 0..1: how periodic the audio is
  beats: number[]; // seconds
  downbeats: number[]; // the "1" of each bar (subset of beats)
  onsets: { t: number; s: number }[]; // sound hits, strength 0..1
  loud: { rate: number; db: number[] }; // RMS level in dBFS, `rate` values per second
  drops: number[]; // where it suddenly gets much louder (a drop / the chorus kicking in)
}

const N = 1024;
const HOP = 512;
// A frame's flux rises as an attack enters the middle of its window: report times there.
const LAG = N / 2;

function fft(re: Float64Array, im: Float64Array) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k;
        const b = a + len / 2;
        const xr = re[b] * cr - im[b] * ci;
        const xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr;
        im[b] = im[a] - xi;
        re[a] += xr;
        im[a] += xi;
        const t = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = t;
      }
    }
  }
}

/** Onset envelope (full band and low band), one value per hop. */
export function onsetEnvelope(x: Float32Array, sr: number): { env: Float64Array; low: Float64Array; fps: number } {
  const frames = Math.max(0, Math.floor((x.length - N) / HOP) + 1);
  const env = new Float64Array(frames);
  const low = new Float64Array(frames);
  const win = new Float64Array(N).map((_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
  const bins = N / 2;
  const lowBin = Math.max(2, Math.round((150 * N) / sr));
  const hiBin = Math.min(bins, Math.round((8000 * N) / sr));
  const wts = new Float64Array(bins).map((_, k) => 700 / (700 + (k * sr) / N));
  let prev = new Float64Array(bins);
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  for (let f = 0; f < frames; f++) {
    const o = f * HOP;
    for (let i = 0; i < N; i++) {
      re[i] = x[o + i] * win[i];
      im[i] = 0;
    }
    fft(re, im);
    const cur = new Float64Array(bins);
    let s = 0;
    let sl = 0;
    for (let k = 1; k < hiBin; k++) {
      const m = Math.log1p(100 * Math.hypot(re[k], im[k]));
      cur[k] = m;
      const d = m - prev[k];
      if (d > 0) {
        // mel-like weighting: the many high bins (hi-hats, noise) don't outvote kicks and snares
        s += d * wts[k];
        if (k <= lowBin) sl += d;
      }
    }
    env[f] = f ? s : 0;
    low[f] = f ? sl : 0;
    prev = cur;
  }
  return { env, low, fps: sr / HOP };
}

/** Subtract a running mean (~0.5 s), keep the positive part, scale to unit std. */
function normalise(env: Float64Array, fps: number): Float64Array {
  const w = Math.max(1, Math.round(fps * 0.25));
  const out = new Float64Array(env.length);
  let acc = 0;
  const pre = new Float64Array(env.length + 1);
  for (let i = 0; i < env.length; i++) pre[i + 1] = pre[i] + env[i];
  for (let i = 0; i < env.length; i++) {
    const a = Math.max(0, i - w);
    const b = Math.min(env.length, i + w + 1);
    out[i] = Math.max(0, env[i] - (pre[b] - pre[a]) / (b - a));
    acc += out[i] * out[i];
  }
  const sd = Math.sqrt(acc / Math.max(1, out.length)) || 1;
  for (let i = 0; i < out.length; i++) out[i] /= sd;
  return out;
}

/** Beat period in frames (fractional) and how periodic the envelope is. */
export function estimateTempo(env: Float64Array, fps: number): { period: number; confidence: number } {
  const minL = Math.floor((60 / 200) * fps);
  const maxL = Math.ceil((60 / 60) * fps);
  const n = env.length;
  if (n < maxL * 3) return { period: fps / 2, confidence: 0 };
  // a little smoothing widens the autocorrelation peaks (periods fall between whole frames)
  env = env.map((_, i) => 0.25 * (env[i - 1] ?? env[i]) + 0.5 * env[i] + 0.25 * (env[i + 1] ?? env[i]));
  let mean = 0;
  for (const v of env) mean += v;
  mean /= n;
  const ac = (L: number) => {
    let s = 0;
    for (let i = 0; i + L < n; i++) s += (env[i] - mean) * (env[i + L] - mean);
    return s / (n - L);
  };
  const zero = ac(0) || 1;
  const acs = new Float64Array(maxL * 2 + 2);
  for (let L = 1; L < acs.length; L++) acs[L] = ac(L);
  let best = minL;
  let bs = -Infinity;
  for (let L = minL; L <= maxL; L++) {
    const bpm = (60 * fps) / L;
    const prior = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 120) / 0.9, 2));
    const s = (acs[L] + 0.5 * acs[2 * L]) * prior;
    if (s > bs) {
      bs = s;
      best = L;
    }
  }
  // Prefer double time when the half period is nearly as periodic (kick on 1 and 3 with a beat on every count)
  const half = Math.round(best / 2);
  if ((60 * fps) / best < 80 && half >= minL - 1) {
    const hb = Math.max(acs[half - 1], acs[half], acs[half + 1]);
    if (hb > 0.45 * acs[best]) best = acs[half - 1] > acs[half] && acs[half - 1] > acs[half + 1] ? half - 1 : acs[half + 1] > acs[half] ? half + 1 : half;
  }
  // parabolic refinement
  const a = acs[best - 1];
  const b = acs[best];
  const c = acs[best + 1];
  const d = a - 2 * b + c;
  const period = d < 0 ? best + (0.5 * (a - c)) / d : best;
  // periodicity: the strongest repeat in the tempo range (noise ≈ 0.1–0.17, music ≳ 0.3)
  let peak = 0;
  for (let L = minL; L <= maxL; L++) peak = Math.max(peak, acs[L]);
  return { period, confidence: Math.max(0, Math.min(1, peak / zero)) };
}

/** Dynamic-programming beat tracker: frame indices of the beats. */
export function trackBeats(env: Float64Array, period: number, tightness = 100): number[] {
  const n = env.length;
  if (!n) return [];
  const score = new Float64Array(n);
  const back = new Int32Array(n).fill(-1);
  const lo = Math.round(period / 2);
  const hi = Math.round(period * 2);
  for (let t = 0; t < n; t++) {
    let best = 0;
    let arg = -1;
    for (let p = t - hi; p <= t - lo; p++) {
      if (p < 0) continue;
      const pen = Math.log((t - p) / period);
      const s = score[p] - tightness * pen * pen;
      if (arg < 0 || s > best) {
        best = s;
        arg = p;
      }
    }
    score[t] = env[t] + (arg >= 0 ? Math.max(0, best) : 0);
    back[t] = arg >= 0 && best > 0 ? arg : -1;
  }
  // end: best-scoring frame in the last period
  let end = n - 1;
  for (let t = Math.max(0, n - Math.round(period)); t < n; t++) if (score[t] > score[end]) end = t;
  const beats: number[] = [];
  for (let t = end; t >= 0; t = back[t]) {
    beats.push(t);
    if (back[t] < 0) break;
  }
  return beats.reverse();
}

/** Local peaks of the envelope: sound hits. */
export function pickOnsets(env: Float64Array, fps: number, minGap = 0.08, lag = 0): { t: number; s: number }[] {
  const w = Math.max(1, Math.round(fps * 0.06));
  const wm = Math.round(fps * 0.25);
  const out: { i: number; v: number }[] = [];
  for (let i = 1; i < env.length - 1; i++) {
    const v = env[i];
    if (v < 1) continue;
    let isMax = true;
    for (let k = Math.max(0, i - w); k <= Math.min(env.length - 1, i + w) && isMax; k++) if (env[k] > v) isMax = false;
    if (!isMax) continue;
    let m = 0;
    let c = 0;
    for (let k = Math.max(0, i - wm); k < i; k++) (m += env[k]), c++;
    if (c && v < (m / c) * 1.5) continue;
    if (out.length && (i - out[out.length - 1].i) / fps < minGap) {
      if (v > out[out.length - 1].v) out[out.length - 1] = { i, v };
      continue;
    }
    out.push({ i, v });
  }
  const sorted = out.map((o) => o.v).sort((a, b) => a - b);
  const top = sorted[Math.floor(sorted.length * 0.95)] || 1;
  return out.map((o) => ({ t: +(o.i / fps + lag).toFixed(3), s: +Math.min(1, o.v / top).toFixed(2) }));
}

/** RMS level in dBFS at `rate` values per second. */
export function loudness(x: Float32Array, sr: number, rate = 4): number[] {
  const win = Math.max(1, Math.round(sr / rate));
  const out: number[] = [];
  for (let o = 0; o < x.length; o += win) {
    let s = 0;
    const e = Math.min(x.length, o + win);
    for (let i = o; i < e; i++) s += x[i] * x[i];
    const rms = Math.sqrt(s / Math.max(1, e - o));
    out.push(Math.round(Math.max(-90, 20 * Math.log10(rms + 1e-9)) * 10) / 10);
  }
  return out;
}

/** Times where the level jumps up a lot and stays up (drops, a chorus kicking in). */
export function findDrops(db: number[], rate: number): number[] {
  const mean = (a: number, b: number) => {
    let s = 0;
    let c = 0;
    for (let i = Math.max(0, a); i < Math.min(db.length, b); i++) (s += Math.pow(10, db[i] / 10)), c++;
    return c ? 10 * Math.log10(s / c + 1e-12) : -90;
  };
  const max = Math.max(-90, ...db);
  const before = Math.round(rate * 2);
  const after = Math.round(rate * 1.5);
  // jump in level at each point: the louder stretch after vs the stretch before
  const J = db.map((_, i) => (i < before || i > db.length - after ? -Infinity : mean(i, i + after) - mean(i - before, i)));
  const out: number[] = [];
  const near = Math.round(rate * 2);
  for (let i = 0; i < J.length; i++) {
    if (J[i] < 6 || mean(i, i + after) < max - 12) continue;
    let top = true;
    for (let k = Math.max(0, i - near); k <= Math.min(J.length - 1, i + near) && top; k++) if (J[k] > J[i] || (J[k] === J[i] && k < i)) top = false;
    if (!top) continue;
    if (out.length && i / rate - out[out.length - 1] < 4) continue;
    out.push(+(i / rate).toFixed(2));
  }
  return out;
}

/** Everything at once. `x`: mono samples (−1..1) at `sr`. */
export function analyseAudio(x: Float32Array, sr: number): AudioAnalysis {
  const duration = x.length / sr;
  const { env: raw, low: rawLow, fps } = onsetEnvelope(x, sr);
  const env = normalise(raw, fps);
  const lowEnv = normalise(rawLow, fps);
  const db = loudness(x, sr, 4);
  const onsets = pickOnsets(env, fps, 0.08, LAG / sr);
  const { period, confidence } = estimateTempo(env, fps);
  let beats: number[] = [];
  let downbeats: number[] = [];
  let bpm: number | null = null;
  if (confidence >= 0.25 && onsets.length >= 8) {
    const frames = trackBeats(env, period);
    // fine-tune each beat to the local envelope peak (±1 frame, parabolic)
    beats = frames.map((f) => {
      const a = env[f - 1] ?? 0;
      const b = env[f];
      const c = env[f + 1] ?? 0;
      const d = a - 2 * b + c;
      const off = d < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / d)) : 0;
      return (f + off) / fps + LAG / sr;
    });
    // fill skipped beats (a gap of ~2 or more periods)
    const P = period / fps;
    const filled: number[] = [];
    for (const [i, t] of beats.entries()) {
      if (i) {
        const gap = t - beats[i - 1];
        const k = Math.round(gap / P);
        if (k >= 2 && Math.abs(gap - k * P) < P * 0.3) for (let j = 1; j < k; j++) filled.push(beats[i - 1] + (gap * j) / k);
      }
      filled.push(t);
    }
    beats = filled;
    // drop beats in silence (intro/outro)
    const quiet = Math.max(-60, Math.max(...db) - 35);
    beats = beats.filter((t) => (db[Math.floor(t * 4)] ?? -90) > quiet).map((t) => +t.toFixed(3));
    bpm = Math.round(((60 * fps) / period) * 10) / 10;
    // bars: the phase (of 4) with the most kick energy
    let bestP = 0;
    let bs = -Infinity;
    for (let p = 0; p < 4; p++) {
      let s = 0;
      for (let i = p; i < beats.length; i += 4) {
        const f = Math.round(beats[i] * fps);
        s += (lowEnv[f] ?? 0) * 2 + (env[f] ?? 0);
      }
      if (s > bs) ((bs = s), (bestP = p));
    }
    downbeats = beats.filter((_, i) => i % 4 === bestP);
  }
  return { v: AUDIO_VERSION, duration: +duration.toFixed(3), bpm, beatConfidence: +confidence.toFixed(2), beats, downbeats, onsets, loud: { rate: 4, db }, drops: findDrops(db, 4) };
}
