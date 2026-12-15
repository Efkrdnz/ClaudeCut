/**
 * Audio analysis of a media file (beats, bars, sound hits, loudness, drops), cached next to it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { spawn } from 'node:child_process';
import { ffmpegPath } from './ffmpeg';
import { analyseAudio, AUDIO_VERSION, type AudioAnalysis } from '../../shared/beats';

const SR = 22050;
const MAX_S = 30 * 60; // analyse at most the first 30 minutes

/** Mono float samples at SR. */
export function decodeMono(file: string, sr = SR, maxS = MAX_S): Promise<Float32Array> {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-i', file, '-t', String(maxS), '-vn', '-ac', '1', '-ar', String(sr), '-f', 'f32le', '-'], { windowsHide: true });
    const chunks: Buffer[] = [];
    let err = '';
    p.stdout.on('data', (d: Buffer) => chunks.push(d));
    p.stderr.on('data', (d) => (err += d));
    p.on('error', reject);
    p.on('close', (code) => {
      const buf = Buffer.concat(chunks);
      if (code !== 0 && !buf.length) return reject(new Error(`Could not read the audio: ${err.split('\n').filter(Boolean).slice(-2).join(' ')}`));
      // one copy into an aligned buffer (reading sample by sample took seconds on a long song)
      const n = Math.floor(buf.length / 4);
      resolve(new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + n * 4)));
    });
  });
}

const running = new Map<string, Promise<AudioAnalysis>>();

/**
 * The worker script next to the bundled backend (dist-electron/audioWorker.cjs). In the installed app it is
 * unpacked from app.asar (a worker thread can't start from inside the archive). In dev (tsx) there is none,
 * and the analysis runs inline.
 */
const workerFile = (() => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  if (!here.endsWith('dist-electron')) return undefined;
  const f = path.join(here.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1'), 'audioWorker.cjs');
  return fs.existsSync(f) ? f : undefined;
})();

/** analyseAudio on a worker thread when the bundled worker exists, otherwise here. */
function analyseOffThread(samples: Float32Array, sr: number): Promise<AudioAnalysis> {
  if (!workerFile || process.env.ARK_AUDIO_INLINE) return Promise.resolve(analyseAudio(samples, sr));
  return new Promise((resolve, reject) => {
    const w = new Worker(workerFile);
    w.once('message', (m: { ok: boolean; a?: AudioAnalysis; error?: string }) => {
      void w.terminate();
      if (m.ok) resolve(m.a!);
      else reject(new Error(m.error));
    });
    w.once('error', (e) => {
      void w.terminate();
      reject(e);
    });
    w.postMessage({ samples, sr }, [samples.buffer as ArrayBuffer]);
  });
}

/** Beats / loudness of a file (source seconds), cached as <file>.audio.json. */
export function audioAnalysis(file: string): Promise<AudioAnalysis> {
  const cache = `${file}.audio.json`;
  try {
    if (fs.existsSync(cache) && fs.statSync(cache).mtimeMs >= fs.statSync(file).mtimeMs) {
      const j = JSON.parse(fs.readFileSync(cache, 'utf8')) as AudioAnalysis;
      if (j.v === AUDIO_VERSION) return Promise.resolve(j);
    }
  } catch {
    /* re-analyse */
  }
  let p = running.get(file);
  if (!p) {
    p = decodeMono(file).then(async (x) => {
      // a broken worker shouldn't break the feature: then decode again (the samples went to it) and do it here
      const a = await analyseOffThread(x, SR).catch(() => decodeMono(file).then((y) => analyseAudio(y, SR)));
      try {
        fs.writeFileSync(cache, JSON.stringify(a));
      } catch {
        /* read-only folder: fine */
      }
      return a;
    });
    running.set(file, p);
    p.finally(() => running.delete(file)).catch(() => {});
  }
  return p;
}
