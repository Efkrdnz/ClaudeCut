import path from 'node:path';
import { db } from '../db';
import { config } from '../config';
import type { Swipe } from '../../shared/types';

export const swipeDir = (id: string) => path.join(config.mediaDir, 'swipes', id);

/** Absolute media path → URL served by /media/ */
export function mediaUrl(abs: string | null): string | null {
  if (!abs) return null;
  const rel = path.relative(config.mediaDir, abs).split(path.sep).join('/');
  return `/media/${rel}`;
}

export function rowToSwipe(r: any): Swipe {
  return {
    id: r.id,
    kit_id: r.kit_id,
    url: r.url,
    title: r.title,
    creator: r.creator,
    folder: r.folder,
    tags: JSON.parse(r.tags),
    bookmarked: !!r.bookmarked,
    brand_id: r.brand_id,
    status: r.status,
    error: r.error,
    video: mediaUrl(r.video_path),
    thumb: mediaUrl(r.thumb_path),
    stats: r.stats_json ? JSON.parse(r.stats_json) : null,
    shots: JSON.parse(r.shots_json),
    transcript: r.transcript_json ? JSON.parse(r.transcript_json) : null,
    meta: JSON.parse(r.meta_json),
    created_at: r.created_at,
  };
}

export function getSwipe(id: string): Swipe | null {
  const r = db.prepare('SELECT * FROM swipes WHERE id=?').get(id);
  return r ? rowToSwipe(r) : null;
}

export function updateSwipe(id: string, patch: Record<string, unknown>) {
  const keys = Object.keys(patch);
  if (!keys.length) return;
  db.prepare(`UPDATE swipes SET ${keys.map((k) => `${k}=@${k}`).join(',')} WHERE id=@id`).run({ ...patch, id });
}
