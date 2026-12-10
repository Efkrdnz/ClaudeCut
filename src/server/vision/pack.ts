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
import { dirSize } from '../storage';

const WIN = process.platform === 'win32';
export const packDir = path.join(config.dataDir, 'vision-pack');
const venvPython = () => process.env.ARK_VISION_PYTHON || path.join(packDir, 'venv', WIN ? 'Scripts/python.exe' : 'bin/python');
const script = () => {
  for (const p of [path.join(config.resourcesDir, 'vision-pack', 'ark_vision.py'), path.join(config.resourcesDir, 'resources', 'vision-pack', 'ark_vision.py')]) if (fs.existsSync(p)) return p;
  return path.join(config.resourcesDir, 'vision-pack', 'ark_vision.py');
};
const reqFile = (tier: string) => path.join(path.dirname(script()), `requirements-${tier}.txt`);
const SAM2_CKPT_URL = 'https://dl.fbaipublicfiles.com/segment_anything_2/092824/sam2.1_hiera_small.pt';
// The package's own name is SAM-2 (uv rejects any other name for it).
const SAM2_SRC = 'SAM-2 @ https://github.com/facebookresearch/sam2/archive/refs/heads/main.zip';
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

/** What's actually in the pack folder (to explain a half-finished install). Cheap file checks only. */
export function packParts() {
  const venv = path.join(packDir, 'venv');
  let site: string | null = null;
  for (const cand of [path.join(venv, 'Lib', 'site-packages'), ...(fs.existsSync(path.join(venv, 'lib')) ? fs.readdirSync(path.join(venv, 'lib')).map((d) => path.join(venv, 'lib', d, 'site-packages')) : [])])
    if (fs.existsSync(cand)) site = cand;
  const has = (pkg: string) => !!site && fs.existsSync(path.join(site, pkg));
  return {
    python: fs.existsSync(venvPython()),
    opencv: has('cv2'),
    torch: has('torch'),
    sam2: has('sam2'),
    model: fs.existsSync(path.join(packDir, 'models', 'sam2.1_hiera_small.pt')),
    finished: fs.existsSync(path.join(packDir, 'tier.txt')),
  };
}
export const forgetPackInfo = () => {
  infoCache = null;
};

/** Free bytes on the drive holding p (null if unknown). */
export async function freeSpace(p: string): Promise<number | null> {
  let d = p;
  while (!fs.existsSync(d) && path.dirname(d) !== d) d = path.dirname(d);
  try {
    const s = await fs.promises.statfs(d);
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    return null;
  }
}
export const driveOf = (p: string) => (WIN ? path.parse(path.resolve(p)).root.replace(/\\$/, '') : path.parse(path.resolve(p)).root) || p;

const GB = (b: number) => (b >= 1e9 ? `${(b / 1e9).toFixed(2)} GB` : `${Math.round(b / 1e6)} MB`);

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
  // Keep everything uv downloads inside the pack folder (so Remove / uninstall frees it), and drop uv's
  // download cache afterwards: the environment keeps its own copy of what it needs.
  const uvCache = path.join(packDir, 'uv-cache');
  // Temp files too: nothing big may land on the system drive when the data folder lives elsewhere.
  const tmp = path.join(packDir, 'tmp');
  fs.mkdirSync(tmp, { recursive: true });
  const uvEnv = { UV_CACHE_DIR: uvCache, UV_PYTHON_INSTALL_DIR: path.join(packDir, 'python'), UV_LINK_MODE: 'copy', TMP: tmp, TEMP: tmp, TMPDIR: tmp };
  // Enough room? (peak use is the download + the unpacked environment)
  const need = tier === 'full' ? 7e9 : 0.6e9;
  const free = await freeSpace(packDir);
  if (free != null && free < need)
    throw new Error(`Not enough space on ${driveOf(packDir)}: ${GB(free)} free, the ${tier === 'full' ? 'GPU' : 'Lite'} pack needs about ${GB(need)} while installing. Free some space, or move ARK’s data to another drive (see the README: ARK_DATA_DIR).`);
  const base = await dirSize(packDir);
  /**
   * One install step. While it runs, report how much has been downloaded/unpacked into the pack folder;
   * progress creeps from p towards `to` as the expected size (MB) comes in.
   */
  const step = async (label: string, p: number, to: number, expectMB: number, cmd: string, args: string[], env: Record<string, string> = {}) => {
    ctx.step(label, p);
    const t0 = await dirSize(packDir);
    const speeds: [number, number][] = [];
    let stop = false;
    const poll = (async () => {
      while (!stop) {
        await new Promise((r) => setTimeout(r, 1500));
        if (stop) break;
        const got = Math.max(0, (await dirSize(packDir)) - t0);
        const now = Date.now();
        speeds.push([now, got]);
        while (speeds.length > 1 && now - speeds[0][0] > 10_000) speeds.shift();
        const [t1, g1] = speeds[0];
        const rate = now > t1 ? ((got - g1) / (now - t1)) * 1000 : 0;
        ctx.step(
          `${label} · ${GB(got)}${expectMB ? ` of ~${GB(expectMB * 1e6)}` : ''}${rate > 50e3 ? ` · ${(rate / 1e6).toFixed(1)} MB/s` : ''}`,
          p + (to - p) * (1 - Math.exp(-got / Math.max(1, expectMB * 1e6))),
        );
      }
    })();
    try {
      const r = await run(cmd, args, { timeoutMs: 60 * 60_000, env: { ...process.env, ...uvEnv, ...env } as any, onStderr: (x) => log.push(x) });
      if (r.code !== 0) throw new Error(`${label} failed: ${(r.stderr || r.stdout).split('\n').filter(Boolean).slice(-4).join(' ')}`);
    } finally {
      stop = true;
      await poll;
    }
  };
  const uv = await uvPath(ctx);
  let r: Awaited<ReturnType<typeof installSteps>>;
  try {
    r = await installSteps(tier, ctx, uv, step);
  } catch (e) {
    // Keep the downloads (inside the pack folder) so pressing Install again continues where it stopped.
    forgetPackInfo();
    await fs.promises.rm(tmp, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
    throw new Error(`${(e as Error).message}\n\nPress Install again to continue: what was already downloaded is kept.`);
  }
  forgetPackInfo();
  await fs.promises.rm(uvCache, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  await fs.promises.rm(tmp, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  // Size once the download cache is gone
  const bytes = await dirSize(packDir);
  return { ...r, bytes, added: bytes - base };
}

async function installSteps(
  tier: 'lite' | 'full',
  ctx: JobCtx,
  uv: string,
  step: (label: string, p: number, to: number, expectMB: number, cmd: string, args: string[], env?: Record<string, string>) => Promise<void>,
) {
  const venv = path.join(packDir, 'venv');
  // (Re)create the environment unless it's there and runs: a half-made or moved one is replaced.
  const healthy = fs.existsSync(venvPython()) && (await run(venvPython(), ['-c', 'import sys; print(sys.version)'], { timeoutMs: 60_000 }).catch(() => ({ code: 1 }))).code === 0;
  if (!healthy) await step('Downloading Python 3.11', 0.05, 0.12, 60, uv, ['venv', venv, '--python', '3.11', '--clear']);
  const py = venvPython();
  await step('Installing OpenCV', 0.12, tier === 'full' ? 0.2 : 0.9, 280, uv, ['pip', 'install', '--python', py, '-r', reqFile('lite')]);
  if (tier === 'full') {
    // Already have the CUDA build of torch (e.g. a retry after a later step failed)? Don't touch it.
    const tv = await run(py, ['-c', 'import torch, torchvision; print(torch.__version__)'], { timeoutMs: 120_000 }).catch(() => ({ code: 1, stdout: '' }));
    if (tv.code === 0 && /\+cu\d+/.test(tv.stdout)) ctx.step(`PyTorch ${tv.stdout.trim()} already installed`, 0.72);
    else await step('Downloading PyTorch with CUDA', 0.2, 0.72, 5000, uv, ['pip', 'install', '--python', py, 'torch', 'torchvision', '--index-url', TORCH_INDEX]);
    await step('Installing SAM 2 dependencies', 0.72, 0.78, 150, uv, ['pip', 'install', '--python', py, '-r', reqFile('full')]);
    // Build against the torch we just installed: no second torch download into a throwaway build environment.
    await step('Installing SAM 2', 0.78, 0.84, 50, uv, ['pip', 'install', '--python', py, '--no-build-isolation', SAM2_SRC], { SAM2_BUILD_CUDA: '0' });
    const models = path.join(packDir, 'models');
    fs.mkdirSync(models, { recursive: true });
    const ckpt = path.join(models, 'sam2.1_hiera_small.pt');
    if (!fs.existsSync(ckpt)) {
      ctx.step('Downloading the SAM 2.1 model', 0.85);
      const res = await fetch(SAM2_CKPT_URL);
      if (!res.ok || !res.body) throw new Error(`Model download failed (${res.status})`);
      const total = Number(res.headers.get('content-length')) || 185e6;
      const out = fs.createWriteStream(ckpt + '.part');
      let got = 0;
      let last = 0;
      for await (const chunk of res.body as any as AsyncIterable<Uint8Array>) {
        got += chunk.length;
        if (!out.write(chunk)) await new Promise<void>((r) => out.once('drain', () => r()));
        if (Date.now() - last > 500) {
          last = Date.now();
          ctx.step(`Downloading the SAM 2.1 model · ${GB(got)} of ${GB(total)}`, 0.85 + 0.1 * Math.min(1, got / total));
        }
      }
      await new Promise<void>((r, j) => out.end((e?: Error | null) => (e ? j(e) : r())));
      fs.renameSync(ckpt + '.part', ckpt);
    }
  }
  // Lite on top of the GPU pack changes nothing (the GPU pack includes it): keep it marked as the GPU pack
  const prevTier = fs.existsSync(path.join(packDir, 'tier.txt')) ? fs.readFileSync(path.join(packDir, 'tier.txt'), 'utf8').trim() : '';
  fs.writeFileSync(path.join(packDir, 'tier.txt'), tier === 'lite' && prevTier === 'full' ? 'full' : tier);
  ctx.step('Checking that it works', 0.97);
  const info = await packInfo(true);
  if (!info.opencv) throw new Error(`Installed, but the pack doesn’t start: ${info.errors.join('; ')}`);
  if (tier === 'full' && !info.sam2) return { info, warning: `SAM 2 isn’t usable (${info.errors.join('; ') || 'no CUDA GPU'}); the Lite tracker will be used.` };
  return { info, warning: undefined as string | undefined };
}

// ── run ──────────────────────────────────────────────────────────────────────
export interface PackTrack {
  backend: string;
  fps: number;
  space: 'src' | 'out';
  frames: { t: number; boxes: [number, number, number, number][]; poly?: [number, number][] }[];
  masks: { base: string; count: number; edges: boolean } | null;
}

export interface TrackPlan {
  /** Sightings (seconds from `start`, boxes as source fractions); an empty list = not on screen then. */
  keys: { t: number; boxes: { x: number; y: number; w: number; h: number }[] }[];
  /** The clip's framing into the output: crop (source fractions) + per-frame affine (output fractions from source fractions). */
  map?: { out: [number, number]; crop: [number, number, number, number]; m: number[][] };
  /** Track backwards in time (the keys are where the thing is at the end). */
  reverse?: boolean;
  /** Keep each box the size it was given (only its position follows). */
  fixed?: boolean;
  /** Rotoscoping: each frame's outline as this many points (`poly`, source fractions). */
  outline?: number;
}

/** Follow the sightings through [start, end] of a source file, frame by frame (and cut out the shapes). */
export async function packTrack(file: string, start: number, end: number, plan: TrackPlan, masks: boolean, fps = 15): Promise<PackTrack> {
  const key = crypto.createHash('sha1').update(JSON.stringify([3, file, fs.statSync(file).mtimeMs, start.toFixed(3), end.toFixed(3), plan, masks, fps])).digest('hex').slice(0, 16);
  const out = path.join(config.mediaDir, 'cache', 'vision', key);
  const done = path.join(out, 'track.json');
  if (!fs.existsSync(done)) {
    fs.mkdirSync(out, { recursive: true });
    const planFile = path.join(out, 'plan.json');
    fs.writeFileSync(planFile, JSON.stringify({ keys: plan.keys.map((k) => ({ t: k.t, boxes: k.boxes.map((b) => [b.x, b.y, b.w, b.h]) })), map: plan.map, reverse: plan.reverse, fixed: plan.fixed, outline: plan.outline }));
    const args = [script(), 'track', '--video', file, '--start', start.toFixed(3), '--end', end.toFixed(3), '--fps', String(fps), '--out', out, '--plan', planFile];
    if (masks) args.push('--masks');
    const env: Record<string, string> = {};
    const ckpt = path.join(packDir, 'models', 'sam2.1_hiera_small.pt');
    if (fs.existsSync(ckpt)) env.ARK_SAM2_CKPT = ckpt;
    const r = await run(venvPython(), args, { timeoutMs: 30 * 60_000, env: { ...process.env, ...env } as any });
    if (r.code !== 0 || !fs.existsSync(done)) throw new Error(`Vision pack failed: ${r.stderr.split('\n').filter(Boolean).slice(-3).join(' ')}`);
  }
  const j = JSON.parse(fs.readFileSync(done, 'utf8'));
  return { backend: j.backend, fps: j.fps, space: j.space ?? 'src', frames: j.frames, masks: j.masks ? { base: mediaUrl(out)!, count: j.masks, edges: !!j.edges } : null };
}
