import path from 'node:path';
import { config } from '../config';

/** "/media/…" URL → absolute path inside the media folder (refuses anything outside it). */
export function mediaPath(url: string): string {
  if (!url.startsWith('/media/')) throw new Error(`Not a media URL: ${url}`);
  const rel = decodeURIComponent(url.slice('/media/'.length).split('?')[0]);
  const abs = path.resolve(config.mediaDir, rel);
  if (!abs.startsWith(path.resolve(config.mediaDir) + path.sep)) throw new Error('Path escapes the media folder');
  return abs;
}
