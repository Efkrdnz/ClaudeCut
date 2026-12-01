/**
 * yt-dlp: downloads a reel for personal analysis only. Downloaded files stay in the swipe cache
 * and are never placed on a publishable timeline.
 */
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config';
import { ffmpegPath, run } from '../media/ffmpeg';

const RELEASE = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/';

function localBin() {
  return path.join(config.binDir, process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');
}

export function ytdlpPath(): string | null {
  if (config.ytdlpPath) return config.ytdlpPath;
  return fs.existsSync(localBin()) ? localBin() : null;
}

/** Fetch yt-dlp on first use. */
export async function ensureYtdlp(): Promise<string> {
  const existing = ytdlpPath();
  if (existing) return existing;
  const asset = process.platform === 'win32' ? 'yt-dlp.exe' : process.platform === 'darwin' ? 'yt-dlp_macos' : 'yt-dlp_linux';
  const res = await fetch(RELEASE + asset);
  if (!res.ok) throw new Error(`Could not download yt-dlp (${res.status}). Set YTDLP_PATH in .env.`);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(localBin(), buf, { mode: 0o755 });
  return localBin();
}

export interface DownloadResult {
  file: string;
  title: string;
  creator: string | null;
  views?: number;
  likes?: number;
  comments?: number;
}

export async function download(url: string, outDir: string): Promise<DownloadResult> {
  const bin = await ensureYtdlp();
  const args = [
    '--no-playlist',
    '-f', 'bv*[ext=mp4][vcodec^=avc1]+ba[ext=m4a]/b[ext=mp4]/bv*+ba/b',
    '--merge-output-format', 'mp4',
    '-o', path.join(outDir, 'source.%(ext)s'),
    '--write-info-json',
    '--no-progress',
  ];
  if (ffmpegPath !== 'ffmpeg') args.push('--ffmpeg-location', ffmpegPath);
  args.push(url);
  const r = await run(bin, args, { timeoutMs: 10 * 60_000 });
  if (r.code !== 0) throw new Error(`yt-dlp failed: ${r.stderr.split('\n').filter(Boolean).slice(-3).join(' ')}`);
  const file = fs.readdirSync(outDir).find((f) => f.startsWith('source.') && !f.endsWith('.json'));
  if (!file) throw new Error('yt-dlp produced no file');
  let info: any = {};
  try {
    info = JSON.parse(fs.readFileSync(path.join(outDir, 'source.info.json'), 'utf8'));
  } catch {
    /* optional */
  }
  const handle = info.uploader_id || info.channel || info.uploader;
  return {
    file: path.join(outDir, file),
    title: info.title || info.description?.slice(0, 80) || 'Untitled reel',
    creator: handle ? (String(handle).startsWith('@') ? handle : `@${handle}`) : null,
    views: info.view_count,
    likes: info.like_count,
    comments: info.comment_count,
  };
}
