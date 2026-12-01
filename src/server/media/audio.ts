/**
 * Audio analysis of a media file (beats, bars, sound hits, loudness, drops), cached next to it.
 */
import fs from 'node:fs';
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
      const out = new Float32Array(Math.floor(buf.length / 4));
      for (let i = 0; i < out.length; i++) out[i] = buf.readFloatLE(i * 4);
      resolve(out);
    });
  });
}

const running = new Map<string, Promise<AudioAnalysis>>();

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
    p = decodeMono(file).then((x) => {
      const a = analyseAudio(x, SR);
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
