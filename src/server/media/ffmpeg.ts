import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { config } from '../config';

const require_ = createRequire(import.meta.url ?? __filename);

function fromPkg(name: string, pick: (m: any) => string | undefined): string {
  try {
    const p = pick(require_(name));
    // Electron asar: binaries must live in app.asar.unpacked
    return p ? p.replace('app.asar', 'app.asar.unpacked') : '';
  } catch {
    return '';
  }
}

const exe = process.platform === 'win32' ? '.exe' : '';
const local = (name: string) => path.join(config.binDir, `${name}${exe}`);
const existing = (...c: string[]) => c.find((p) => p && fs.existsSync(p)) ?? '';

// Order: .env override → npm package binary (if its download actually happened) → ARK's own copy.
export let ffmpegPath = config.ffmpegPath || existing(fromPkg('ffmpeg-static', (m) => m?.default ?? m), local('ffmpeg')) || local('ffmpeg');
export let ffprobePath = config.ffprobePath || existing(fromPkg('ffprobe-static', (m) => m?.path), local('ffprobe')) || local('ffprobe');

export const ffmpegAvailable = () => fs.existsSync(ffmpegPath) && fs.existsSync(ffprobePath);
export let ffmpegStatus: 'ok' | 'downloading' | 'missing' = ffmpegAvailable() ? 'ok' : 'missing';

/**
 * If no ffmpeg is present (e.g. npm skipped ffmpeg-static's download), fetch a full build once:
 * BtbN's GPL build on Windows (libx264, NVENC, libass), the static build elsewhere.
 */
let ensuring: Promise<void> | null = null;
export function ensureFfmpeg(): Promise<void> {
  if (ffmpegAvailable()) return Promise.resolve();
  ensuring ??= (async () => {
    if (process.platform !== 'win32' && process.platform !== 'linux') throw new Error('Install ffmpeg and set FFMPEG_PATH / FFPROBE_PATH in .env');
    ffmpegStatus = 'downloading';
    const url =
      process.platform === 'win32'
        ? 'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip'
        : 'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-linux64-gpl.tar.xz';
    const res = await fetch(url);
    if (!res.ok) throw new Error(`ffmpeg download failed (${res.status})`);
    const archive = path.join(config.binDir, path.basename(url));
    fs.writeFileSync(archive, Buffer.from(await res.arrayBuffer()));
    const tmp = path.join(config.binDir, 'ffmpeg-extract');
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.mkdirSync(tmp, { recursive: true });
    await new Promise<void>((ok, bad) => {
      // Windows 10+ ships bsdtar (tar.exe), which also unpacks .zip
      const p = spawn('tar', ['-xf', archive, '-C', tmp], { windowsHide: true });
      p.on('error', bad);
      p.on('close', (c) => (c === 0 ? ok() : bad(new Error('could not unpack ffmpeg'))));
    });
    for (const name of ['ffmpeg', 'ffprobe']) {
      const found = findIn(tmp, `${name}${exe}`);
      if (!found) throw new Error(`${name} missing from the download`);
      fs.copyFileSync(found, local(name));
      if (!exe) fs.chmodSync(local(name), 0o755);
    }
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.rmSync(archive, { force: true });
    ffmpegPath = local('ffmpeg');
    ffprobePath = local('ffprobe');
    ffmpegStatus = 'ok';
  })().catch((e) => {
    ffmpegStatus = 'missing';
    ensuring = null;
    throw e;
  });
  return ensuring;
}

function findIn(dir: string, name: string): string | null {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      const r = findIn(p, name);
      if (r) return r;
    } else if (e.name.toLowerCase() === name.toLowerCase()) return p;
  }
  return null;
}

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export function run(cmd: string, args: string[], opts: { timeoutMs?: number; onStderr?: (s: string) => void; cwd?: string; env?: NodeJS.ProcessEnv } = {}): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { windowsHide: true, cwd: opts.cwd, env: opts.env, stdio: ['ignore', 'pipe', 'pipe'] }); // no stdin: ffmpeg can wait on an open one
    let stdout = '';
    let stderr = '';
    const t = opts.timeoutMs ? setTimeout(() => child.kill(), opts.timeoutMs) : null;
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => {
      const s = d.toString();
      stderr += s;
      opts.onStderr?.(s);
    });
    child.on('error', (e) => {
      if (t) clearTimeout(t);
      reject(e);
    });
    child.on('close', (code) => {
      if (t) clearTimeout(t);
      resolve({ code: code ?? -1, stdout, stderr });
    });
  });
}

export async function ffmpeg(args: string[], timeoutMs = 10 * 60_000) {
  const r = await run(ffmpegPath, ['-hide_banner', '-y', ...args], { timeoutMs });
  if (r.code !== 0) throw new Error(`ffmpeg failed: ${r.stderr.split('\n').slice(-6).join('\n')}`);
  return r;
}

export interface Probe {
  duration: number;
  width: number;
  height: number;
  fps: number;
  vcodec: string;
  hasAudio: boolean;
  colorSpace: string | null; // e.g. bt709, smpte170m; null when the file doesn't say
}

export async function probe(file: string): Promise<Probe> {
  const r = await run(ffprobePath, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file]);
  if (r.code !== 0) throw new Error(`ffprobe failed: ${r.stderr}`);
  const j = JSON.parse(r.stdout);
  const v = j.streams.find((s: any) => s.codec_type === 'video');
  if (!v) throw new Error('No video stream');
  const [n, d] = String(v.avg_frame_rate || v.r_frame_rate || '30/1').split('/').map(Number);
  return {
    duration: Number(j.format.duration ?? v.duration ?? 0),
    width: v.width,
    height: v.height,
    fps: d ? n / d : n,
    colorSpace: v.color_space && v.color_space !== 'unknown' ? String(v.color_space) : null,
    vcodec: v.codec_name,
    hasAudio: j.streams.some((s: any) => s.codec_type === 'audio'),
  };
}

/** Duration/dimensions of any media file, audio-only included. */
export async function probeMedia(file: string): Promise<{ duration: number; width: number | null; height: number | null; hasAudio: boolean; hasVideo: boolean }> {
  const r = await run(ffprobePath, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file]);
  if (r.code !== 0) throw new Error(`ffprobe failed: ${r.stderr}`);
  const j = JSON.parse(r.stdout);
  const v = j.streams.find((s: any) => s.codec_type === 'video' && s.disposition?.attached_pic !== 1);
  return {
    duration: Number(j.format.duration ?? 0),
    width: v?.width ?? null,
    height: v?.height ?? null,
    hasAudio: j.streams.some((s: any) => s.codec_type === 'audio'),
    hasVideo: !!v,
  };
}

/** Per-frame scene-change scores, computed once on a downscaled copy. */
export async function sceneScores(file: string): Promise<{ t: number; score: number }[]> {
  const r = await run(
    ffmpegPath,
    ['-hide_banner', '-i', file, '-an', '-vf', "scale=320:-2,select='gte(scene,0)',metadata=print", '-f', 'null', '-'],
    { timeoutMs: 10 * 60_000 },
  );
  const out: { t: number; score: number }[] = [];
  let t = NaN;
  for (const line of r.stderr.split('\n')) {
    const m = line.match(/pts_time:([\d.]+)/);
    if (m) t = Number(m[1]);
    const s = line.match(/lavfi\.scene_score=([\d.]+)/);
    if (s && !Number.isNaN(t)) out.push({ t, score: Number(s[1]) });
  }
  return out;
}

/**
 * Pick cuts from per-frame scene scores.
 * A frame is a cut when it is a local peak (±3 frames) and either clears the hard threshold or
 * stands well above the local median (adaptive). The adaptive rule catches cuts between
 * similar-looking shots; the median term stops fast camera motion from producing false cuts.
 * `sensitivity` is the lowest score that can still count as a cut.
 */
export function pickCuts(scores: { t: number; score: number }[], hard = 0.28, sensitivity = 0.06): number[] {
  const cuts: number[] = [];
  const win = 15;
  for (let i = 1; i < scores.length; i++) {
    const s = scores[i].score;
    if (s < sensitivity) continue;
    let peak = true;
    for (let j = Math.max(0, i - 3); j <= Math.min(scores.length - 1, i + 3); j++) {
      if (j !== i && scores[j].score > s) peak = false;
    }
    if (!peak) continue;
    const local = scores
      .slice(Math.max(0, i - win), i + win + 1)
      .filter((_, k) => k !== Math.min(i, win))
      .map((x) => x.score)
      .sort((a, b) => a - b);
    const median = local[Math.floor(local.length / 2)] ?? 0;
    if (s >= hard || s >= median * 4 + 0.04) cuts.push(scores[i].t);
  }
  return cuts;
}

export async function extractFrame(file: string, t: number, out: string, width = 360) {
  await ffmpeg(['-ss', t.toFixed(3), '-i', file, '-frames:v', '1', '-vf', `scale=${width}:-2`, '-q:v', '4', out], 60_000);
}

export async function extractWav16k(file: string, out: string) {
  await ffmpeg(['-i', file, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', out]);
}

/** Make sure the browser can play it (H.264/AAC MP4, faststart). */
export async function ensurePlayableMp4(file: string, out: string): Promise<string> {
  const p = await probe(file);
  if (p.vcodec === 'h264' && file.toLowerCase().endsWith('.mp4')) return file;
  await ffmpeg(['-i', file, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-c:a', 'aac', '-movflags', '+faststart', out]);
  return out;
}
