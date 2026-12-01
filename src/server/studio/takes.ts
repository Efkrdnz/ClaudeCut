import fs from 'node:fs';
import path from 'node:path';
import { nanoid } from 'nanoid';
import { db } from '../db';
import { config } from '../config';
import { ffmpeg, probe } from '../media/ffmpeg';
import { encoderArgs, videoEncoder } from '../media/encoder';
import { mediaUrl } from '../swipe/repo';
import { buildAudioChain, DEFAULT_MIXER, type MixerSettings } from '../../shared/audio';
import type { Take, TakeFile, TakeMarker } from '../../shared/types';
import type { JobCtx } from '../jobs';

export const takeDir = (sessionId: string, idx: number) => path.join(config.mediaDir, 'sessions', sessionId, `take_${String(idx).padStart(3, '0')}`);

export interface StoredFile {
  cam: number;
  label: string;
  raw: string; // absolute path of the untouched original
  mp4: string | null; // absolute path of the processed copy
  width?: number;
  height?: number;
}

export function rowToTake(r: any): Take {
  const files: StoredFile[] = JSON.parse(r.files_json);
  return {
    id: r.id,
    session_id: r.session_id,
    timeline_id: r.timeline_id,
    idx: r.idx,
    started_at: r.started_at,
    duration: r.duration,
    status: r.status,
    files: files.map((f): TakeFile => ({ cam: f.cam, label: f.label, raw: mediaUrl(f.raw)!, mp4: mediaUrl(f.mp4), width: f.width, height: f.height })),
    markers: JSON.parse(r.markers_json),
    settings: JSON.parse(r.settings_json),
    error: r.error,
  };
}

export const getTakeRow = (id: string) => db.prepare('SELECT * FROM takes WHERE id=?').get(id) as any;

/** Raw recordings keep the container MediaRecorder produced. */
export function rawExt(mime: string) {
  return mime.includes('mp4') ? 'mp4' : 'webm';
}

/**
 * After recording: for each camera, make an edit-ready MP4 (H.264 30p + AAC 48 kHz) next to the
 * untouched original, with the mixer's audio chain applied.
 */
export async function processTake(takeId: string, ctx: JobCtx) {
  const row = getTakeRow(takeId);
  const files: StoredFile[] = JSON.parse(row.files_json);
  const settings = JSON.parse(row.settings_json);
  const mixer: MixerSettings = { ...DEFAULT_MIXER, ...(settings.mixer ?? {}) };
  const chain = buildAudioChain(mixer);
  const enc = await videoEncoder();
  try {
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      ctx.step(`Processing camera ${f.cam}`, (i + 0.1) / files.length);
      if (!fs.existsSync(f.raw) || fs.statSync(f.raw).size === 0) throw new Error(`Camera ${f.cam}: nothing was recorded`);
      const out = f.raw.replace(/\.raw\.(webm|mp4)$/, '.mp4');
      // MediaRecorder output has a variable frame rate; normalise to 30p for editing.
      const args = ['-fflags', '+genpts', '-i', f.raw, '-map', '0:v:0', '-map', '0:a:0?', '-vf', 'fps=30', ...encoderArgs(enc), '-pix_fmt', 'yuv420p'];
      if (chain) args.push('-af', chain);
      args.push('-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-movflags', '+faststart');
      args.push('-metadata', `creation_time=${row.started_at}`, '-timecode', tcFromIso(row.started_at), out);
      await ffmpeg(args, 60 * 60_000);
      const q = await probe(out);
      Object.assign(f, { mp4: out, width: q.width, height: q.height });
      db.prepare("INSERT INTO assets (id,path,kind,meta_json) VALUES (?,?,'take',?)").run(
        nanoid(10),
        out,
        JSON.stringify({ take_id: takeId, cam: f.cam, raw: f.raw, duration: q.duration, encoder: enc, audio_chain: chain }),
      );
    }
    const durations = await Promise.all(files.map((f) => probe(f.mp4!).then((x) => x.duration)));
    const duration = Math.max(row.duration, ...durations);
    db.prepare("UPDATE takes SET status='ready', files_json=?, duration=?, error=NULL WHERE id=?").run(JSON.stringify(files), duration, takeId);
    if (row.timeline_id) db.prepare('UPDATE timelines SET rec=1 WHERE id=?').run(row.timeline_id);
    db.prepare("UPDATE sessions SET status='filmed' WHERE id=? AND status='to_film'").run(row.session_id);
    return { take_id: takeId };
  } catch (e) {
    db.prepare("UPDATE takes SET status='error', error=?, files_json=? WHERE id=?").run((e as Error).message, JSON.stringify(files), takeId);
    throw e;
  }
}

/** Time-of-day timecode at 30 fps ("HH:MM:SS:FF") from the take's start, so ISO files line up. */
export function tcFromIso(iso: string): string {
  const d = new Date(iso);
  const ff = Math.min(29, Math.floor((d.getMilliseconds() / 1000) * 30));
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}:${p(ff)}`;
}

export function cleanMarkers(m: TakeMarker[]): TakeMarker[] {
  return m.filter((x) => Number.isFinite(x.t) && x.t >= 0).sort((a, b) => a.t - b.t);
}
