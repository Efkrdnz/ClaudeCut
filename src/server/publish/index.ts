import fs from 'node:fs';
import path from 'node:path';
import { nanoid } from 'nanoid';
import { db } from '../db';
import { extractFrame } from '../media/ffmpeg';
import { getSecret, seal, unseal } from '../secrets';
import type { Connection, Platform, Post, PostOptions } from '../../shared/types';
import { beginAuth, redirectUri } from './oauth';
import { facebook, instagram, metaConnectionsFromUserToken, metaProvider } from './meta';
import { creatorInfo, tiktok, tiktokProvider } from './tiktok';
import { googleProvider, youtube } from './youtube';
import type { NewConnection, PlatformAdapter, Provider, ProviderAdapter, StoredConnection } from './types';

export const PROVIDERS: Record<Provider, ProviderAdapter> = { google: googleProvider, meta: metaProvider, tiktok: tiktokProvider };
export const ADAPTERS: Record<Platform, PlatformAdapter> = { youtube, instagram, facebook, tiktok };
export const providerFor = (p: Platform): Provider => (p === 'youtube' ? 'google' : p === 'tiktok' ? 'tiktok' : 'meta');

// ── Connections ──────────────────────────────────────────────────────────────
const rowToConnection = (r: any): Connection => ({
  id: r.id,
  brand_id: r.brand_id,
  platform: r.platform,
  account: r.account,
  account_id: r.account_id,
  created_at: r.created_at,
  meta: JSON.parse(r.meta_json || '{}'),
});

export function listConnections(brandId?: string | null): Connection[] {
  const rows = brandId === undefined ? db.prepare('SELECT * FROM connections ORDER BY created_at').all() : db.prepare('SELECT * FROM connections WHERE brand_id IS ? ORDER BY created_at').all(brandId);
  return (rows as any[]).map(rowToConnection);
}

function stored(id: string): StoredConnection {
  const r = db.prepare('SELECT * FROM connections WHERE id=?').get(id) as any;
  if (!r) throw new Error('That account is no longer connected');
  return { id: r.id, platform: r.platform, account: r.account, account_id: r.account_id, token: JSON.parse(unseal(String(r.token_enc))), meta: JSON.parse(r.meta_json || '{}') };
}

function saveConnections(brandId: string | null, list: NewConnection[]) {
  for (const c of list) {
    const existing = db.prepare('SELECT id FROM connections WHERE brand_id IS ? AND platform=? AND account_id=?').get(brandId, c.platform, c.account_id) as any;
    const tok = seal(JSON.stringify(c.token));
    if (existing) db.prepare('UPDATE connections SET account=?, token_enc=?, meta_json=? WHERE id=?').run(c.account, tok, JSON.stringify(c.meta ?? {}), existing.id);
    else
      db.prepare('INSERT INTO connections (id,brand_id,platform,account,account_id,token_enc,meta_json) VALUES (?,?,?,?,?,?,?)').run(
        nanoid(10),
        brandId,
        c.platform,
        c.account,
        c.account_id,
        tok,
        JSON.stringify(c.meta ?? {}),
      );
  }
}

export function deleteConnection(id: string) {
  db.prepare('DELETE FROM connections WHERE id=?').run(id);
}

// Sign-in attempts the UI polls
const attempts = new Map<string, { status: 'waiting' | 'done' | 'error'; accounts: string[]; error: string | null }>();
export const attemptStatus = (state: string) => attempts.get(state) ?? null;

export async function startConnect(provider: Provider, brandId: string | null) {
  const p = PROVIDERS[provider];
  const clientId = getSecret(p.credentials[0]);
  const clientSecret = getSecret(p.credentials[1]);
  if (!clientId || !clientSecret) throw new Error('Add your developer app’s credentials first');
  const a = await beginAuth(provider);
  attempts.set(a.state, { status: 'waiting', accounts: [], error: null });
  a.code
    .then((code) => p.exchange({ clientId, clientSecret, code, redirect: a.redirect, verifier: a.verifier }))
    .then((list) => {
      saveConnections(brandId, list);
      attempts.set(a.state, { status: 'done', accounts: list.map((c) => `${c.platform}: ${c.account}`), error: null });
    })
    .catch((e: Error) => attempts.set(a.state, { status: 'error', accounts: [], error: e.message }));
  return { authUrl: p.authorizeUrl({ clientId, redirect: a.redirect, state: a.state, challenge: a.challenge }), state: a.state, redirect: a.redirect };
}

/** Meta alternative to OAuth: paste a user access token (e.g. from Graph API Explorer). */
export async function connectMetaToken(brandId: string | null, userToken: string) {
  const list = await metaConnectionsFromUserToken(userToken.trim());
  saveConnections(brandId, list);
  return list.map((c) => `${c.platform}: ${c.account}`);
}

export const providerInfo = () =>
  (Object.values(PROVIDERS) as ProviderAdapter[]).map((p) => ({
    provider: p.provider,
    platforms: p.platforms,
    credentials: p.credentials,
    configured: p.credentials.every((n) => !!getSecret(n)),
    guide: p.guide,
    redirect: redirectUri(p.provider),
  }));

// ── Posts ────────────────────────────────────────────────────────────────────
export const rowToPost = (r: any): Post => ({
  id: r.id,
  brand_id: r.brand_id,
  platform: r.platform,
  connection_id: r.connection_id,
  account: r.account,
  export_id: r.export_id,
  title: r.title,
  caption: r.caption,
  status: r.status,
  url: r.url,
  error: r.error,
  scheduled_at: r.scheduled_at,
  progress: r.progress ?? 0,
  ts: r.ts,
  options: JSON.parse(r.options_json || '{}'),
});

const update = (id: string, patch: Record<string, unknown>) => {
  const keys = Object.keys(patch);
  db.prepare(`UPDATE posts SET ${keys.map((k) => `${k}=@${k}`).join(',')} WHERE id=@id`).run({ ...patch, id } as any);
};

export interface Target {
  platform: Platform;
  connection_id: string | null; // null = manual upload (logged only)
  options: PostOptions;
}

export function createPosts(a: { exportId: string; brandId: string | null; title: string; caption: string; scheduledAt: string | null; targets: Target[] }): Post[] {
  const ex = db.prepare('SELECT * FROM exports WHERE id=?').get(a.exportId) as any;
  if (!ex || !fs.existsSync(ex.path)) throw new Error('That export file is missing. Export the timeline again.');
  const when = a.scheduledAt ? new Date(a.scheduledAt) : null;
  if (when && (isNaN(when.getTime()) || when.getTime() < Date.now() + 60_000)) throw new Error('Schedule at least a minute ahead');
  const ids: string[] = [];
  for (const t of a.targets) {
    const conn = t.connection_id ? (db.prepare('SELECT * FROM connections WHERE id=?').get(t.connection_id) as any) : null;
    if (t.connection_id && (!conn || conn.platform !== t.platform)) throw new Error(`Unknown ${t.platform} account`);
    const id = nanoid(10);
    const native = !!when && !!conn && ADAPTERS[t.platform].nativeSchedule;
    db.prepare(
      'INSERT INTO posts (id,brand_id,platform,status,connection_id,export_id,account,title,caption,options_json,scheduled_at,ts) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
    ).run(
      id,
      a.brandId,
      t.platform,
      !conn ? 'manual' : when && !native ? 'scheduled' : 'queued',
      t.connection_id,
      a.exportId,
      conn?.account ?? null,
      a.title,
      a.caption,
      JSON.stringify({ ...t.options, nativeSchedule: native }),
      when ? when.toISOString() : null,
      new Date().toISOString(),
    );
    ids.push(id);
  }
  for (const id of ids) {
    const p = db.prepare('SELECT status FROM posts WHERE id=?').get(id) as any;
    if (p.status === 'queued') void runPost(id);
  }
  return ids.map((id) => rowToPost(db.prepare('SELECT * FROM posts WHERE id=?').get(id)));
}

const running = new Set<string>();
export async function runPost(id: string) {
  if (running.has(id)) return;
  running.add(id);
  try {
    const r = db.prepare('SELECT * FROM posts WHERE id=?').get(id) as any;
    const post = rowToPost(r);
    const ex = db.prepare('SELECT * FROM exports WHERE id=?').get(post.export_id) as any;
    const conn = stored(post.connection_id!);
    const adapter = ADAPTERS[post.platform];
    update(id, { status: 'uploading', progress: 0, error: null });
    // Fresh token saved back (refresh tokens can rotate).
    const tok = await adapter.fresh(conn);
    if (tok !== conn.token) db.prepare('UPDATE connections SET token_enc=? WHERE id=?').run(seal(JSON.stringify(tok)), conn.id);
    conn.token = tok;
    let coverJpg: string | null = null;
    if (post.options.coverMs != null) {
      coverJpg = path.join(path.dirname(ex.path), `cover_${Math.round(post.options.coverMs)}.jpg`);
      if (!fs.existsSync(coverJpg)) await extractFrame(ex.path, post.options.coverMs / 1000, coverJpg, 1080).catch(() => (coverJpg = null));
    }
    let last = 0;
    const res = await adapter.publish(
      conn,
      {
        file: ex.path,
        title: post.title ?? '',
        caption: post.caption ?? '',
        options: post.options,
        scheduledAt: post.options.nativeSchedule && post.scheduled_at ? new Date(post.scheduled_at) : null,
        coverJpg,
      },
      (f) => {
        if (f - last > 0.02 || f >= 1) {
          last = f;
          update(id, { progress: Math.round(f * 100) / 100 });
        }
      },
    );
    update(id, { status: res.status, external_id: res.externalId, url: res.url, progress: 1 });
  } catch (e) {
    update(id, { status: 'failed', error: (e as Error).message });
  } finally {
    running.delete(id);
  }
}

export function retryPost(id: string) {
  const p = db.prepare('SELECT * FROM posts WHERE id=?').get(id) as any;
  if (!p || p.status !== 'failed' || !p.connection_id) throw new Error('Only failed posts to a connected account can be retried');
  update(id, { status: 'queued', error: null });
  void runPost(id);
}

export function cancelPost(id: string) {
  const p = db.prepare('SELECT * FROM posts WHERE id=?').get(id) as any;
  if (!p || p.status !== 'scheduled' || p.external_id) throw new Error('Only posts ARK is still holding can be cancelled here (cancel platform-scheduled ones on the platform)');
  update(id, { status: 'cancelled' });
}

/** App-side scheduler for platforms without native scheduling (runs while ARK is open). */
let timer: ReturnType<typeof setInterval> | null = null;
export function startScheduler() {
  if (timer) return;
  const tick = () => {
    const due = db.prepare("SELECT id FROM posts WHERE status='scheduled' AND external_id IS NULL AND connection_id IS NOT NULL AND scheduled_at <= ?").all(new Date().toISOString()) as any[];
    for (const d of due) void runPost(d.id);
    // Uploads interrupted by a restart: try again.
    for (const s of db.prepare("SELECT id FROM posts WHERE status IN ('queued','uploading')").all() as any[]) if (!running.has(s.id)) void runPost(s.id);
  };
  timer = setInterval(tick, Number(process.env.ARK_SCHEDULER_MS ?? 30_000));
  setTimeout(tick, 2000);
}

export async function tiktokOptions(connectionId: string) {
  const c = stored(connectionId);
  if (c.platform !== 'tiktok') throw new Error('Not a TikTok account');
  const tok = await tiktok.fresh(c);
  if (tok !== c.token) db.prepare('UPDATE connections SET token_enc=? WHERE id=?').run(seal(JSON.stringify(tok)), c.id);
  const info = await creatorInfo(tok.access_token);
  return {
    privacy: (info.privacy_level_options ?? ['SELF_ONLY']) as string[],
    maxDurationSec: info.max_video_post_duration_sec ?? null,
    commentDisabled: !!info.comment_disabled,
    duetDisabled: !!info.duet_disabled,
    stitchDisabled: !!info.stitch_disabled,
  };
}
