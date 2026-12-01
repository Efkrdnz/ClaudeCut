/**
 * Disk use: what ARK keeps where, how big it is, and cleaning up what can be re-made or re-downloaded.
 * Everything lives in the data folder (%APPDATA%\ark-video on Windows) except uv's own cache from older
 * vision-pack installs, which we also show so it can be removed.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config } from './config';

const WIN = process.platform === 'win32';

/** Total size of a folder (bytes). Missing → 0. Doesn't follow links. */
export async function dirSize(p: string): Promise<number> {
  let total = 0;
  const stack = [p];
  while (stack.length) {
    const d = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(d, { withFileTypes: true });
    } catch {
      try {
        const st = await fs.promises.lstat(d);
        if (st.isFile()) total += st.size;
      } catch {
        /* gone */
      }
      continue;
    }
    for (const e of entries) {
      const full = path.join(d, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) stack.push(full);
      else {
        try {
          total += (await fs.promises.lstat(full)).size;
        } catch {
          /* raced */
        }
      }
    }
  }
  return total;
}

/** uv's default locations (used by vision-pack installs before 0.1.7). */
export function legacyUvDirs(): { cache: string; python: string } {
  const home = os.homedir();
  if (WIN) {
    const local = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    const roaming = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    return { cache: path.join(local, 'uv', 'cache'), python: path.join(roaming, 'uv', 'python') };
  }
  return { cache: path.join(process.env.XDG_CACHE_HOME || path.join(home, '.cache'), 'uv'), python: path.join(home, '.local', 'share', 'uv', 'python') };
}

export type StorageId = 'media' | 'exports' | 'cache' | 'vision' | 'tools' | 'uv-cache';
export interface StorageItem {
  id: StorageId;
  label: string;
  detail: string;
  path: string;
  bytes: number;
  cleanable: boolean; // safe to delete (re-made / re-downloaded)
}

const vision = () => path.join(config.dataDir, 'vision-pack');
const caches = () => [path.join(config.mediaDir, 'cache'), path.join(config.dataDir, 'cache')];
/** Thumbnails, frame grabs and waveforms written next to media files. Transcripts (.words.json) are kept. */
const SIDE_CACHE = /\.(f\d+\.jpg|thumb\.jpg|peaks\.json)$/;

async function sideCacheFiles(): Promise<string[]> {
  const out: string[] = [];
  const stack = [config.mediaDir];
  while (stack.length) {
    const d = stack.pop()!;
    let entries: fs.Dirent[] = [];
    try {
      entries = await fs.promises.readdir(d, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) {
        if (full !== path.join(config.mediaDir, 'cache')) stack.push(full);
      } else if (SIDE_CACHE.test(e.name) && !e.name.endsWith('.thumb.jpg')) out.push(full);
    }
  }
  return out;
}

export async function storageReport(): Promise<{ dataDir: string; total: number; free: number | null; items: StorageItem[] }> {
  const media = await dirSize(config.mediaDir);
  const exportsB = await dirSize(path.join(config.mediaDir, 'exports'));
  const cacheDirs = await Promise.all(caches().map(dirSize));
  const side = await sideCacheFiles();
  let sideB = 0;
  for (const f of side) sideB += (await fs.promises.stat(f).catch(() => ({ size: 0 }))).size;
  const cacheB = cacheDirs.reduce((a, b) => a + b, 0) + sideB;
  const visionB = await dirSize(vision());
  const toolsB = await dirSize(config.binDir);
  const uv = legacyUvDirs();
  const uvB = await dirSize(uv.cache);
  const items: StorageItem[] = [
    { id: 'media', label: 'Imported & recorded media', detail: 'Your videos, takes, images and sounds', path: config.mediaDir, bytes: Math.max(0, media - exportsB - cacheDirs[0] - sideB), cleanable: false },
    { id: 'exports', label: 'Exports', detail: 'Finished videos', path: path.join(config.mediaDir, 'exports'), bytes: exportsB, cleanable: false },
    { id: 'cache', label: 'Cache', detail: 'Frame grabs, waveforms, tracking results (re-made when needed)', path: caches()[0], bytes: cacheB, cleanable: true },
    { id: 'vision', label: 'AI vision pack', detail: 'Python, OpenCV, PyTorch, SAM 2 (download again any time)', path: vision(), bytes: visionB, cleanable: true },
    { id: 'tools', label: 'Tools', detail: 'ffmpeg, uv, yt-dlp', path: config.binDir, bytes: toolsB, cleanable: false },
  ];
  if (uvB > 0) items.push({ id: 'uv-cache', label: 'Old download cache (uv)', detail: 'Left by earlier vision-pack installs; only a cache', path: uv.cache, bytes: uvB, cleanable: true });
  const total = items.filter((i) => i.id !== 'uv-cache').reduce((a, b) => a + b.bytes, 0) + (await dirSize(config.dbPath));
  let free: number | null = null;
  try {
    const st = await fs.promises.statfs(config.dataDir);
    free = Number(st.bavail) * Number(st.bsize);
  } catch {
    free = null;
  }
  return { dataDir: config.dataDir, total, free, items };
}

/** Delete something cleanable. Returns bytes freed. */
export async function cleanStorage(id: StorageId): Promise<number> {
  const before = (await storageReport()).items.find((i) => i.id === id)?.bytes ?? 0;
  const rm = (p: string) => fs.promises.rm(p, { recursive: true, force: true, maxRetries: 3 });
  if (id === 'cache') {
    for (const d of caches()) await rm(d);
    for (const f of await sideCacheFiles()) await rm(f);
    fs.mkdirSync(caches()[0], { recursive: true });
  } else if (id === 'vision') await rm(vision());
  else if (id === 'uv-cache') await rm(legacyUvDirs().cache);
  else throw new Error('That folder holds your own files; remove them yourself if you want to.');
  return before;
}
