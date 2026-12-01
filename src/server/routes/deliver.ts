import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../db';
import { readResource } from '../config';
import { claudeJson } from '../ai/claude';
import { getScript } from '../scripts/repo';
import { mediaUrl } from '../swipe/repo';
import { canStoreSecrets, secretSource } from '../secrets';
import { PLATFORM_LABEL, type ExportListItem, type Platform } from '../../shared/types';
import {
  attemptStatus,
  cancelPost,
  connectMetaToken,
  createPosts,
  deleteConnection,
  listConnections,
  providerInfo,
  retryPost,
  rowToPost,
  startConnect,
  startScheduler,
  tiktokOptions,
} from '../publish';

const PlatformZ = z.enum(['youtube', 'instagram', 'facebook', 'tiktok']);

export async function deliverRoutes(app: FastifyInstance) {
  startScheduler();

  // Providers + credential status (values never returned)
  app.get('/api/connections/providers', () => ({
    canStore: canStoreSecrets(),
    providers: providerInfo().map((p) => ({ ...p, credentials: p.credentials.map((n) => ({ name: n, source: secretSource(n) })) })),
  }));
  app.get<{ Querystring: { brand?: string } }>('/api/connections', (req) => listConnections(req.query.brand === undefined ? undefined : req.query.brand || null));
  app.post<{ Params: { provider: string } }>('/api/connections/:provider/start', async (req) => {
    const provider = z.enum(['google', 'meta', 'tiktok']).parse(req.params.provider);
    const { brand_id } = z.object({ brand_id: z.string().nullable() }).parse(req.body);
    return startConnect(provider, brand_id);
  });
  app.get<{ Params: { state: string } }>('/api/connections/attempt/:state', (req, reply) => attemptStatus(req.params.state) ?? reply.code(404).send({ error: 'Unknown sign-in' }));
  app.post('/api/connections/meta/token', async (req) => {
    const b = z.object({ brand_id: z.string().nullable(), token: z.string().min(20) }).parse(req.body);
    return { accounts: await connectMetaToken(b.brand_id, b.token) };
  });
  // What TikTok lets this account post as (unaudited apps: only SELF_ONLY)
  app.get<{ Params: { id: string } }>('/api/connections/:id/tiktok', async (req) => tiktokOptions(req.params.id));
  app.delete<{ Params: { id: string } }>('/api/connections/:id', (req) => {
    deleteConnection(req.params.id);
    return { ok: true };
  });

  // All exports, newest first
  app.get('/api/exports', () =>
    (db.prepare('SELECT e.*, t.name AS timeline_name FROM exports e JOIN timelines t ON t.id = e.timeline_id ORDER BY e.created_at DESC LIMIT 100').all() as any[]).map(
      (r): ExportListItem => ({
        id: r.id,
        timeline_id: r.timeline_id,
        url: mediaUrl(r.path)!,
        srt: mediaUrl(r.srt_path ?? null),
        created_at: r.created_at,
        meta: JSON.parse(r.meta_json || '{}'),
        timeline_name: r.timeline_name,
        file: r.path,
      }),
    ),
  );

  // Caption + hashtags + YouTube title written by Claude in the brand voice
  app.post('/api/deliver/caption', async (req) => {
    const b = z.object({ export_id: z.string(), brand_id: z.string().nullable(), platforms: z.array(PlatformZ).default([]) }).parse(req.body);
    const ex = db.prepare('SELECT e.*, t.session_id FROM exports e JOIN timelines t ON t.id=e.timeline_id WHERE e.id=?').get(b.export_id) as any;
    if (!ex) throw new Error('Export not found');
    const session = ex.session_id ? (db.prepare('SELECT script_id FROM sessions WHERE id=?').get(ex.session_id) as any) : null;
    const script = session ? getScript(session.script_id) : null;
    const brandId = b.brand_id ?? script?.brand_id ?? null;
    const brand = brandId ? (db.prepare('SELECT name, voice_md FROM brands WHERE id=?').get(brandId) as any) : null;
    const spoken = (script?.body ?? '')
      .split(/\r?\n/)
      .filter((l) => !/^\s*(##|>)/.test(l))
      .join(' ')
      .trim();
    const prompt = readResource('prompts/caption-writer.md')
      .replace('{{BRAND}}', brand?.name ?? '(no brand)')
      .replace('{{VOICE}}', brand?.voice_md ?? 'Direct and plain.')
      .replace('{{SCRIPT}}', spoken || '(no script: write a neutral caption)')
      .replace('{{PLATFORMS}}', (b.platforms.length ? b.platforms : (['instagram', 'tiktok', 'youtube'] as Platform[])).map((p) => PLATFORM_LABEL[p]).join(', '));
    const r = await claudeJson<{ caption: string; hashtags: string[]; youtube_title: string }>({
      task: 'caption-writer',
      tier: 'fast',
      system: 'You write short-form social captions.',
      prompt,
      schema: JSON.parse(readResource('schemas/caption-writer.json')),
    });
    return { ...r, hashtags: r.hashtags.map((h) => h.replace(/^#/, '').replace(/\s+/g, '')).filter(Boolean).slice(0, 8) };
  });

  // Create posts. The UI always shows a confirmation first; `confirm: true` is required here too.
  app.post('/api/posts', (req) => {
    const b = z
      .object({
        export_id: z.string(),
        brand_id: z.string().nullable(),
        title: z.string().max(100).default(''),
        caption: z.string().max(5000),
        scheduled_at: z.string().nullable().default(null),
        confirm: z.literal(true),
        targets: z
          .array(
            z.object({
              platform: PlatformZ,
              connection_id: z.string().nullable(),
              options: z
                .object({
                  privacy: z.enum(['public', 'unlisted', 'private', 'SELF_ONLY', 'MUTUAL_FOLLOW_FRIENDS', 'FOLLOWER_OF_CREATOR', 'PUBLIC_TO_EVERYONE']).optional(),
                  coverMs: z.number().min(0).optional(),
                  shareToFeed: z.boolean().optional(),
                  allowComments: z.boolean().optional(),
                  allowDuet: z.boolean().optional(),
                  allowStitch: z.boolean().optional(),
                })
                .default({}),
            }),
          )
          .min(1),
      })
      .parse(req.body);
    return createPosts({ exportId: b.export_id, brandId: b.brand_id, title: b.title, caption: b.caption, scheduledAt: b.scheduled_at, targets: b.targets });
  });
  app.get<{ Querystring: { brand?: string } }>('/api/posts', (req) =>
    (req.query.brand
      ? (db.prepare('SELECT * FROM posts WHERE brand_id IS ? ORDER BY ts DESC LIMIT 200').all(req.query.brand) as any[])
      : (db.prepare('SELECT * FROM posts ORDER BY ts DESC LIMIT 200').all() as any[])
    ).map(rowToPost),
  );
  app.post<{ Params: { id: string } }>('/api/posts/:id/retry', (req) => {
    retryPost(req.params.id);
    return { ok: true };
  });
  app.post<{ Params: { id: string } }>('/api/posts/:id/cancel', (req) => {
    cancelPost(req.params.id);
    return { ok: true };
  });
}
