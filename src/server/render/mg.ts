/**
 * Motion graphics in the export: the same drawMg the preview uses, drawn in Node on a Skia canvas
 * (@napi-rs/canvas), encoded to a video with alpha (QuickTime Animation: fast, and mostly-transparent frames
 * compress to almost nothing) and cached by what's in it.
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Image } from '@napi-rs/canvas';
import type { Clip } from '../../shared/edl';
import { drawMg, fillParams, MG_FONT_FILES, type Mg, type MgCtx } from '../../shared/mg';
import { drawMgClip } from '../../shared/mgClip';
import { config } from '../config';
import { ffmpegPath } from '../media/ffmpeg';
import { mediaPath } from '../media/paths';

// Loaded on first use, so a machine where the native canvas can't load only loses graphics, not the app
let skia: Promise<typeof import('@napi-rs/canvas')> | null = null;
async function canvasLib() {
  skia ??= import('@napi-rs/canvas').catch((e) => {
    skia = null;
    throw new Error(`Motion graphics can't be drawn on this PC (canvas library failed to load: ${(e as Error).message})`);
  });
  return skia;
}

let fontsReady = false;
export async function registerMgFonts() {
  const { GlobalFonts } = await canvasLib();
  if (fontsReady) return;
  fontsReady = true;
  const dirs = [path.join(config.resourcesDir, 'resources', 'fonts'), path.join(config.resourcesDir, 'fonts')];
  const dir = dirs.find((d) => fs.existsSync(d));
  if (!dir) return;
  for (const [family, file] of Object.entries(MG_FONT_FILES)) {
    const f = path.join(dir, file);
    if (fs.existsSync(f)) GlobalFonts.registerFromPath(f, family);
  }
}

/** Load the images a graphic uses (media URLs) before drawing it. */
async function loadImages(mg: Mg): Promise<(src: string) => Image | null> {
  const { loadImage } = await canvasLib();
  const map = new Map<string, Image>();
  for (const l of mg.layers) {
    if (l.type !== 'image' || !l.src) continue;
    const src = fillParams(l.src, mg.params);
    if (map.has(src)) continue;
    const file = src.startsWith('/media/') ? mediaPath(src) : null;
    if (file && fs.existsSync(file)) map.set(src, await loadImage(fs.readFileSync(file)).catch(() => null as unknown as Image));
  }
  return (src) => map.get(src) ?? null;
}

/** One frame as PNG bytes (tests, thumbnails). */
export async function mgFramePng(mg: Mg, t: number, D: number, W: number, H: number, bg?: string): Promise<Buffer> {
  await registerMgFonts();
  const { createCanvas } = await canvasLib();
  const images = await loadImages(mg);
  const cv = createCanvas(W, H);
  const g = cv.getContext('2d');
  if (bg) {
    g.fillStyle = bg;
    g.fillRect(0, 0, W, H);
  }
  drawMg(g as unknown as MgCtx, mg, t, D, W, H, images as never);
  return cv.toBuffer('image/png');
}

/**
 * Render a graphic clip (duration D) to a .mov with alpha at W×H, fps; cached. Returns the file.
 * Frames are piped raw to ffmpeg (backpressure respected), so nothing big is written but the result.
 */
export async function renderMgClip(c: Clip, W: number, H: number, fps: number, onFrame?: (p: number) => void): Promise<string> {
  await registerMgFonts();
  const { createCanvas } = await canvasLib();
  const mg = c.mg!;
  const D = c.duration;
  const linked = !!c.mg?.link || !!c.mg?.layers.some((l) => l.count?.at?.length);
  // linked graphics depend on where the clip sits (beats, markers, footage); others don't
  const key = crypto.createHash('sha1').update(JSON.stringify([2, { ...c, id: '', start: linked ? c.start : 0, lane: 'G1', name: '' }, W, H, fps])).digest('hex').slice(0, 20);
  const dir = path.join(config.mediaDir, 'cache', 'mg');
  fs.mkdirSync(dir, { recursive: true });
  const out = path.join(dir, `${key}.mov`);
  if (fs.existsSync(out)) return out;
  const images = await loadImages(mg);
  const cv = createCanvas(W, H);
  const g = cv.getContext('2d');
  const n = Math.max(1, Math.round(D * fps));
  const tmp = `${out}.part.mov`;
  const ff = spawn(ffmpegPath, ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${W}x${H}`, '-framerate', String(fps), '-i', 'pipe:0', '-c:v', 'qtrle', '-pix_fmt', 'argb', tmp], { windowsHide: true });
  let err = '';
  ff.stderr.on('data', (d) => (err += d));
  const done = new Promise<number>((res, rej) => {
    ff.on('error', rej);
    ff.on('close', (c) => res(c ?? 1));
  });
  for (let i = 0; i < n; i++) {
    g.clearRect(0, 0, W, H);
    drawMgClip(g as unknown as MgCtx, c, i / fps, W, H, images as never);
    const px = g.getImageData(0, 0, W, H).data;
    if (!ff.stdin.write(Buffer.from(px.buffer, px.byteOffset, px.byteLength))) await new Promise((r) => ff.stdin.once('drain', r));
    onFrame?.((i + 1) / n);
  }
  ff.stdin.end();
  const code = await done;
  if (code !== 0) {
    fs.rmSync(tmp, { force: true });
    throw new Error(`Motion graphic render failed: ${err.split('\n').filter(Boolean).slice(-2).join(' ')}`);
  }
  fs.renameSync(tmp, out);
  return out;
}
