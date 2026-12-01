import { nanoid } from 'nanoid';
import { db } from '../db';
import { mediaUrl } from '../swipe/repo';
import { kitId } from '../../shared/stats';
import type { Script } from '../../shared/types';

const SELECT = `SELECT s.*, sw.thumb_path AS swipe_thumb_path, sw.creator AS swipe_creator
  FROM scripts s LEFT JOIN swipes sw ON sw.id = s.swipe_id`;

export function rowToScript(r: any): Script {
  return {
    id: r.id,
    title: r.title,
    kit_id: r.kit_id,
    type: r.type,
    body: r.body,
    wpm: r.wpm,
    tags: JSON.parse(r.tags),
    folder: r.folder,
    saved_for_later: !!r.saved_for_later,
    swipe_id: r.swipe_id,
    brand_id: r.brand_id,
    topic: r.topic,
    shot_list: r.shot_list_json ? JSON.parse(r.shot_list_json) : null,
    meta: JSON.parse(r.meta_json || '{}'),
    created_at: r.created_at,
    updated_at: r.updated_at || r.created_at,
    swipe_thumb: mediaUrl(r.swipe_thumb_path ?? null),
    swipe_creator: r.swipe_creator ?? null,
  };
}

export function getScript(id: string): Script | null {
  const r = db.prepare(`${SELECT} WHERE s.id=?`).get(id);
  return r ? rowToScript(r) : null;
}

export function listScripts(brand?: string, q?: string): Script[] {
  const where: string[] = [];
  const args: Record<string, string> = {};
  if (brand) {
    where.push('s.brand_id=@brand');
    args.brand = brand;
  }
  if (q) {
    where.push('(s.title LIKE @q OR s.kit_id LIKE @q OR sw.creator LIKE @q OR s.topic LIKE @q)');
    args.q = `%${q.replace(/^@/, '')}%`;
  }
  return db
    .prepare(`${SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY COALESCE(NULLIF(s.updated_at,''), s.created_at) DESC`)
    .all(args)
    .map(rowToScript);
}

export function insertScript(p: Partial<Script> & { title: string }): Script {
  const id = nanoid(10);
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO scripts (id,title,kit_id,type,body,wpm,tags,folder,saved_for_later,swipe_id,brand_id,topic,shot_list_json,meta_json,created_at,updated_at)
     VALUES (@id,@title,@kit,@type,@body,@wpm,@tags,@folder,@saved,@swipe,@brand,@topic,@shots,@meta,@now,@now)`,
  ).run({
    id,
    title: p.title,
    kit: kitId(`${p.title}:${id}`),
    type: p.type ?? 'ig_reel',
    body: p.body ?? '',
    wpm: p.wpm ?? 184,
    tags: JSON.stringify(p.tags ?? []),
    folder: p.folder ?? 'Reels / Reel Kits',
    saved: p.saved_for_later ? 1 : 0,
    swipe: p.swipe_id ?? null,
    brand: p.brand_id ?? null,
    topic: p.topic ?? null,
    shots: p.shot_list ? JSON.stringify(p.shot_list) : null,
    meta: JSON.stringify(p.meta ?? {}),
    now,
  });
  return getScript(id)!;
}

const COLS: Record<string, (v: any) => unknown> = {
  title: (v) => v,
  type: (v) => v,
  body: (v) => v,
  wpm: (v) => v,
  tags: (v) => JSON.stringify(v),
  folder: (v) => v,
  saved_for_later: (v) => (v ? 1 : 0),
  swipe_id: (v) => v,
  brand_id: (v) => v,
  topic: (v) => v,
  shot_list: (v) => (v ? JSON.stringify(v) : null),
  meta: (v) => JSON.stringify(v),
};
const COLNAME: Record<string, string> = { shot_list: 'shot_list_json', meta: 'meta_json' };

export function updateScript(id: string, patch: Partial<Script>) {
  const keys = Object.keys(patch).filter((k) => k in COLS);
  if (!keys.length) return getScript(id);
  const args: Record<string, unknown> = { id, now: new Date().toISOString() };
  for (const k of keys) args[k] = COLS[k]((patch as any)[k]);
  db.prepare(`UPDATE scripts SET ${keys.map((k) => `${COLNAME[k] ?? k}=@${k}`).join(',')}, updated_at=@now WHERE id=@id`).run(args as any);
  return getScript(id);
}
