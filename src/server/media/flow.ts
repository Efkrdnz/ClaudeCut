/**
 * Smooth slow motion: an optical-flow proxy of part of a source (ffmpeg minterpolate, motion-compensated).
 * Same timing as the source, just more frames, so the preview and the export use it as a drop-in replacement
 * for the slowed-down clip.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../config';
import { ffmpegPath, probe, run } from './ffmpeg';
import { mediaPath } from './paths';
import { mediaUrl } from '../swipe/repo';
import type { JobCtx } from '../jobs';
import { flowFps } from '../../shared/edl';

export interface FlowResult {
  needed: boolean;
  reason?: string;
  flow?: { src: string; from: number; to: number; fps: number };
}


export async function makeFlowProxy(src: string, from: number, to: number, minSpeed: number, ctx: JobCtx): Promise<FlowResult> {
  const file = mediaPath(src);
  const p = await probe(file);
  const target = flowFps(minSpeed);
  if (p.fps >= target * 0.95)
    return { needed: false, reason: `The footage is already ${Math.round(p.fps)} fps, enough real frames for ${minSpeed}× in a 30 fps export: it's smooth as it is.` };
  const a = Math.max(0, from);
  const b = Math.min(p.duration || to, to);
  const key = crypto.createHash('sha1').update(JSON.stringify([2, file, fs.statSync(file).mtimeMs, a.toFixed(3), b.toFixed(3), target])).digest('hex').slice(0, 16);
  const dir = path.join(config.mediaDir, 'cache', 'flow');
  fs.mkdirSync(dir, { recursive: true });
  const out = path.join(dir, `${key}.mp4`);
  if (!fs.existsSync(out)) {
    const tmp = `${out}.part.mp4`;
    const len = b - a;
    ctx.step(`Optical flow: ${Math.round(p.fps)} → ${target} fps`, 0.02);
    const vf = [
      ...(p.width > 1920 ? ['scale=1920:-2'] : []),
      // motion-compensated interpolation; scene cuts are not blended across
      `minterpolate=fps=${target}:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1:scd=fdiff`,
      'format=yuv420p',
    ].join(',');
    const r = await run(
      ffmpegPath,
      ['-hide_banner', '-y', '-ss', a.toFixed(3), '-t', len.toFixed(3), '-i', file, '-an', '-vf', vf, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '15', '-g', String(Math.round(target / 2)), '-movflags', '+faststart', tmp],
      {
        timeoutMs: 3 * 60 * 60_000,
        onStderr: (s) => {
          const m = s.match(/time=(\d+):(\d+):([\d.]+)/);
          if (m) ctx.step(`Optical flow: ${Math.round(p.fps)} → ${target} fps`, Math.min(0.98, (Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])) / len));
        },
      },
    );
    if (r.code !== 0 || !fs.existsSync(tmp)) throw new Error(`Optical flow failed: ${r.stderr.split('\n').filter(Boolean).slice(-3).join(' ')}`);
    fs.renameSync(tmp, out);
  }
  return { needed: true, flow: { src: mediaUrl(out)!, from: +a.toFixed(3), to: +b.toFixed(3), fps: target } };
}
