/**
 * Vision pack: a private Python environment running vision-pack/ark_vision.py.
 * Lite = OpenCV (CPU). Full = + CUDA PyTorch + SAM 2.1 (NVIDIA GPU).
 * Installed with uv (fetched on first use) into <data>/vision-pack.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../config';
import { run } from '../media/ffmpeg';
import { mediaUrl } from '../swipe/repo';
import type { JobCtx } from '../jobs';

const WIN = process.platform === 'win32';
export const packDir = path.join(config.dataDir, 'vision-pack');
const venvPython = () => process.env.ARK_VISION_PYTHON || path.join(packDir, 'venv', WIN ? 'Scripts/python.exe' : 'bin/python');
const script = () => {
  for (const p of [path.join(config.resourcesDir, 'vision-pack', 'ark_vision.py'), path.join(config.resourcesDir, 'resources', 'vision-pack', 'ark_vision.py')]) if (fs.existsSync(p)) return p;
  return path.join(config.resourcesDir, 'vision-pack', 'ark_vision.py');
};
const reqFile = (tier: string) => path.join(path.dirname(script()), `requirements-${tier}.txt`);
const SAM2_CKPT_URL = 'https://dl.fbaipublicfiles.com/segment_anything_2/092824/sam2.1_hiera_small.pt';
const SAM2_SRC = 'sam2 @ https://github.com/facebookresearch/sam2/archive/refs/heads/main.zip';
const TORCH_INDEX = 'https://download.pytorch.org/whl/cu124';

export interface PackInfo {
  installed: 'none' | 'lite' | 'full';
  opencv: boolean;
  sam2: boolean;
  cuda: boolean;
  device: string;
  errors: string[];
  backend: 'sam2' | 'opencv' | null;
}

let infoCache: { at: number; info: PackInfo } | null = null;

export async function packInfo(force = false): Promise<PackInfo> {
  if (!force && infoCache && Date.now() - infoCache.at < 60_000) return infoCache.info;
  const tierFile = path.join(packDir, 'tier.txt');
  const installed = (fs.existsSync(tierFile) ? fs.readFileSync(tierFile, 'utf8').trim() : process.env.ARK_VISION_PYTHON ? 'lite' : 'none') as PackInfo['installed'];
  let info: PackInfo = { installed: 'none', opencv: false, sam2: false, cuda: false, device: 'cpu', errors: [], backend: null };
  if (fs.existsSync(venvPython())) {
    const r = await run(venvPython(), [script(), 'info'], { timeoutMs: 120_000 }).catch((e) => ({ code: 1, stdout: '', stderr: String(e) }));
    try {
      const j = JSON.parse(r.stdout.trim().split('\n').pop() ?? '{}');
      info = { installed, opencv: !!j.opencv, sam2: !!j.sam2, cuda: !!j.cuda, device: j.device ?? 'cpu', errors: j.errors ?? [], backend: j.sam2 ? 'sam2' : j.opencv ? 'opencv' : null };
    } catch {
      info.errors.push(r.stderr.slice(-300));
    }
  }
  infoCache = { at: Date.now(), info };
  return info;
}

export const packReady = async () => !!(await packInfo()).backend;

// ── install ──────────────────────────────────────────────────────────────────
async function uvPath(ctx: JobCtx): Promise<string> {
  const local = path.join(config.binDir, WIN ? 'uv.exe' : 'uv');
  if (fs.existsSync(local)) return local;
  const onPath = await run(WIN ? 'where' : 'which', ['uv']).catch(() => null);
  const found = onPath?.code === 0 ? onPath.stdout.split(/\r?\n/).find(Boolean)?.trim() : null;
  if (found) return found;
  ctx.step('Downloading uv (Python installer)', 0.02);
  const asset = WIN ? 'uv-x86_64-pc-windows-msvc.zip' : process.platform === 'darwin' ? 'uv-aarch64-apple-darwin.tar.gz' : 'uv-x86_64-unknown-linux-gnu.tar.gz';
  const res = await fetch(`https://github.com/astral-sh/uv/releases/latest/download/${asset}`);
  if (!res.ok) throw new Error(`Could not download uv (${res.status})`);
  const archive = path.join(config.binDir, asset);
  fs.writeFileSync(archive, Buffer.from(await res.arrayBuffer()));
  const tmp = path.join(config.binDir, 'uv-extract');
  fs.mkdirSync(tmp, { recursive: true });
  // Windows 10+ ships bsdtar, which also unpacks .zip
  const x = await run('tar', ['-xf', archive, '-C', tmp]);
  if (x.code !== 0) throw new Error(`Could not unpack uv: ${x.stderr}`);
  const exe = findFile(tmp, WIN ? 'uv.exe' : 'uv');
  if (!exe) throw new Error('uv not found in the download');
  fs.copyFileSync(exe, local);
  if (!WIN) fs.chmodSync(local, 0o755);
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.rmSync(archive, { force: true });
  return local;
}

function findFile(dir: string, name: string): string | null {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      const r = findFile(p, name);
      if (r) return r;
    } else if (e.name === name) return p;
  }
  return null;
}

export async function installPack(tier: 'lite' | 'full', ctx: JobCtx) {
  fs.mkdirSync(packDir, { recursive: true });
  const log: string[] = [];
  const step = async (label: string, p: number, cmd: string, args: string[], env: Record<string, string> = {}) => {
    ctx.step(label, p);
    const r = await run(cmd, args, { timeoutMs: 60 * 60_000, env: { ...process.env, ...env } as any, onStderr: (s) => log.push(s) });
    if (r.code !== 0) throw new Error(`${label} failed: ${(r.stderr || r.stdout).split('\n').filter(Boolean).slice(-4).join(' ')}`);
  };
  const uv = await uvPath(ctx);
  const venv = path.join(packDir, 'venv');
  if (!fs.existsSync(venvPython())) await step('Creating the Python environment', 0.08, uv, ['venv', venv, '--python', '3.11']);
  const py = venvPython();
  await step('Installing OpenCV', 0.2, uv, ['pip', 'install', '--python', py, '-r', reqFile('lite')]);
  if (tier === 'full') {
    await step('Installing PyTorch with CUDA (large download)', 0.3, uv, ['pip', 'install', '--python', py, 'torch', 'torchvision', '--index-url', TORCH_INDEX]);
    await step('Installing SAM 2 dependencies', 0.7, uv, ['pip', 'install', '--python', py, '-r', reqFile('full')]);
    await step('Installing SAM 2', 0.78, uv, ['pip', 'install', '--python', py, SAM2_SRC], { SAM2_BUILD_CUDA: '0' });
    const models = path.join(packDir, 'models');
    fs.mkdirSync(models, { recursive: true });
    const ckpt = path.join(models, 'sam2.1_hiera_small.pt');
    if (!fs.existsSync(ckpt)) {
      ctx.step('Downloading the SAM 2.1 model (~180 MB)', 0.85);
      const res = await fetch(SAM2_CKPT_URL);
      if (!res.ok) throw new Error(`Model download failed (${res.status})`);
      fs.writeFileSync(ckpt + '.part', Buffer.from(await res.arrayBuffer()));
      fs.renameSync(ckpt + '.part', ckpt);
    }
  }
  fs.writeFileSync(path.join(packDir, 'tier.txt'), tier);
  ctx.step('Checking', 0.97);
  const info = await packInfo(true);
  if (!info.opencv) throw new Error(`Installed, but the pack doesn’t start: ${info.errors.join('; ')}`);
  if (tier === 'full' && !info.sam2) return { info, warning: `SAM 2 isn’t usable (${info.errors.join('; ') || 'no CUDA GPU'}); the Lite tracker will be used.` };
  return { info };
}

// ── run ──────────────────────────────────────────────────────────────────────
export interface PackTrack {
  backend: string;
  fps: number;
  frames: { t: number; boxes: [number, number, number, number][] }[];
  masks: { base: string; count: number } | null;
}

/** Follow `boxes` (source fractions at `start`) through [start, end] of a source file. */
export async function packTrack(file: string, start: number, end: number, boxes: { x: number; y: number; w: number; h: number }[], masks: boolean, fps = 15): Promise<PackTrack> {
  const key = crypto.createHash('sha1').update(JSON.stringify([file, fs.statSync(file).mtimeMs, start.toFixed(3), end.toFixed(3), boxes, masks, fps])).digest('hex').slice(0, 16);
  const out = path.join(config.mediaDir, 'cache', 'vision', key);
  const done = path.join(out, 'track.json');
  if (!fs.existsSync(done)) {
    const args = [script(), 'track', '--video', file, '--start', start.toFixed(3), '--end', end.toFixed(3), '--fps', String(fps), '--out', out];
    for (const b of boxes) args.push('--box', [b.x, b.y, b.w, b.h].map((v) => v.toFixed(5)).join(','));
    if (masks) args.push('--masks');
    const env: Record<string, string> = {};
    const ckpt = path.join(packDir, 'models', 'sam2.1_hiera_small.pt');
    if (fs.existsSync(ckpt)) env.ARK_SAM2_CKPT = ckpt;
    const r = await run(venvPython(), args, { timeoutMs: 15 * 60_000, env: { ...process.env, ...env } as any });
    if (r.code !== 0 || !fs.existsSync(done)) throw new Error(`Vision pack failed: ${r.stderr.split('\n').filter(Boolean).slice(-3).join(' ')}`);
  }
  const j = JSON.parse(fs.readFileSync(done, 'utf8'));
  return { backend: j.backend, fps: j.fps, frames: j.frames, masks: j.masks ? { base: mediaUrl(out)!, count: j.masks } : null };
}
