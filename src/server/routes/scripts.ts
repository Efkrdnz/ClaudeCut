import type { FastifyInstance } from 'fastify';
import { nanoid } from 'nanoid';
import { z } from 'zod';
import { db, tx } from '../db';
import { startJob } from '../jobs';
import { getScript, insertScript, listScripts, updateScript } from '../scripts/repo';
import { adaptToTopic, buildAdaptPrompt } from '../scripts/adapt';
import { getSwipe } from '../swipe/repo';
import type { Hook, Session, TimelineRow } from '../../shared/types';

const VideoType = z.enum(['ig_reel', 'tiktok', 'yt_short', 'fb_reel']);

const ScriptPatch = z
  .object({
    title: z.string().min(1).max(200),
    type: VideoType,
    body: z.string().max(100_000),
    wpm: z.number().int().min(60).max(400),
    tags: z.array(z.string().max(40)).max(30),
    folder: z.string().max(200),
    saved_for_later: z.boolean(),
    swipe_id: z.string().nullable(),
    brand_id: z.string().nullable(),
    topic: z.string().max(2000).nullable(),
  })
  .partial();

const rowToTimeline = (r: any): TimelineRow => ({
  id: r.id,
  project_id: r.project_id,
  session_id: r.session_id,
  name: r.name,
  duration: r.duration,
  rec: !!r.rec,
  created_at: r.created_at,
});

export async function scriptRoutes(app: FastifyInstance) {
  app.get<{ Querystring: { brand?: string; q?: string } }>('/api/scripts', (req) => listScripts(req.query.brand, req.query.q));

  app.get<{ Params: { id: string } }>('/api/scripts/:id', (req, reply) => getScript(req.params.id) ?? reply.code(404).send({ error: 'Not found' }));

  app.post('/api/scripts', (req) => {
    const b = ScriptPatch.parse(req.body ?? {});
    return insertScript({ ...b, title: b.title ?? 'Untitled script' });
  });

  app.patch<{ Params: { id: string } }>('/api/scripts/:id', (req, reply) => {
    if (!getScript(req.params.id)) return reply.code(404).send({ error: 'Not found' });
    return updateScript(req.params.id, ScriptPatch.parse(req.body));
  });

  app.delete<{ Params: { id: string } }>('/api/scripts/:id', (req) => {
    db.prepare('DELETE FROM scripts WHERE id=?').run(req.params.id);
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/scripts/:id/duplicate', (req, reply) => {
    const s = getScript(req.params.id);
    if (!s) return reply.code(404).send({ error: 'Not found' });
    const { id: _id, kit_id: _k, created_at: _c, updated_at: _u, ...rest } = s;
    return insertScript({ ...rest, title: `${s.title} (copy)` });
  });

  // Format transfer (background job; Claude can take a minute)
  const AdaptBody = z.object({
    swipe_id: z.string(),
    topic: z.string().min(3).max(2000),
    brand_id: z.string().nullable(),
    notes: z.string().max(2000).optional(),
    script_id: z.string().nullable().optional(),
    type: VideoType.optional(),
  });
  app.post('/api/scripts/adapt', (req) => {
    const b = AdaptBody.parse(req.body);
    buildAdaptPrompt(b); // fail fast on an unready swipe
    return { job: startJob('format-transfer', (ctx) => adaptToTopic(b, ctx)) };
  });
  app.post('/api/scripts/adapt/preview', (req) => ({ prompt: buildAdaptPrompt(AdaptBody.parse(req.body)).prompt }));

  // Film This Reel: a session named after the script + its Main timeline
  app.post<{ Params: { id: string } }>('/api/scripts/:id/film', (req, reply) => {
    const s = getScript(req.params.id);
    if (!s) return reply.code(404).send({ error: 'Not found' });
    const { project_id, mode } = z.object({ project_id: z.string(), mode: z.enum(['film', 'heygen']).default('film') }).parse(req.body);
    const swipe = s.swipe_id ? getSwipe(s.swipe_id) : null;
    const sessionId = nanoid(10);
    const timelineId = nanoid(10);
    tx(() => {
      db.prepare('INSERT INTO sessions (id,script_id,status,name,mode,created_at) VALUES (?,?,?,?,?,?)').run(
        sessionId,
        s.id,
        'to_film',
        s.title,
        mode,
        new Date().toISOString(),
      );
      db.prepare('INSERT INTO timelines (id,project_id,session_id,name,edl_json,duration,rec) VALUES (?,?,?,?,?,?,0)').run(
        timelineId,
        project_id,
        sessionId,
        `${s.title} · Main`,
        JSON.stringify({ version: 1, fps: 30, width: 1080, height: 1920, lanes: [], clips: [], markers: [], decisions: [] }),
        swipe?.stats?.duration ?? 0,
      );
    });
    return { session_id: sessionId, timeline: rowToTimeline(db.prepare('SELECT * FROM timelines WHERE id=?').get(timelineId)) };
  });

  // Hook Bank: saved + AI alternatives + the hook lines of analyzed swipes
  app.get<{ Querystring: { brand?: string } }>('/api/hooks', (req) => {
    const brand = req.query.brand ?? null;
    const own = db
      .prepare(`SELECT * FROM hooks ${brand ? 'WHERE brand_id=@b OR brand_id IS NULL' : ''} ORDER BY created_at DESC`)
      .all(brand ? { b: brand } : {}) as any[];
    const hooks: Hook[] = own.map((h) => ({ id: h.id, text: h.text, brand_id: h.brand_id, source: h.source }));
    const swipes = db.prepare("SELECT id, kit_id, shots_json FROM swipes WHERE status='ready' ORDER BY created_at DESC LIMIT 50").all() as any[];
    for (const sw of swipes) {
      const text = (JSON.parse(sw.shots_json) as any[])
        .filter((s) => s.role === 'hook')
        .map((s) => s.words)
        .join(' ')
        .trim();
      if (text) hooks.push({ id: `swipe:${sw.id}`, text, brand_id: null, source: 'swipe' });
    }
    return hooks;
  });
  app.post('/api/hooks', (req) => {
    const b = z.object({ text: z.string().min(1).max(500), brand_id: z.string().nullable() }).parse(req.body);
    const id = nanoid(10);
    db.prepare("INSERT INTO hooks (id,text,brand_id,source) VALUES (?,?,?,'saved')").run(id, b.text.trim(), b.brand_id);
    return { id, text: b.text.trim(), brand_id: b.brand_id, source: 'saved' } satisfies Hook;
  });
  app.delete<{ Params: { id: string } }>('/api/hooks/:id', (req) => {
    db.prepare('DELETE FROM hooks WHERE id=?').run(req.params.id);
    return { ok: true };
  });

  // Sessions (Film Queue) and timelines (list only until Slice 5)
  app.get('/api/sessions', () =>
    (db
      .prepare(
        `SELECT s.*, (SELECT COUNT(*) FROM takes k WHERE k.session_id = s.id) AS takes,
           (SELECT id FROM timelines t WHERE t.session_id = s.id ORDER BY created_at LIMIT 1) AS timeline_id
         FROM sessions s ORDER BY s.created_at DESC`,
      )
      .all() as any[]).map(
      (r): Session => ({
        id: r.id,
        script_id: r.script_id,
        name: r.name,
        status: r.status,
        mode: r.mode,
        created_at: r.created_at,
        takes: r.takes,
        timeline_id: r.timeline_id,
      }),
    ),
  );
  app.get<{ Querystring: { project?: string } }>('/api/timelines', (req) =>
    (db
      .prepare(`SELECT * FROM timelines ${req.query.project ? 'WHERE project_id=@p' : ''} ORDER BY created_at DESC`)
      .all(req.query.project ? { p: req.query.project } : {}) as any[]).map(rowToTimeline),
  );
}
