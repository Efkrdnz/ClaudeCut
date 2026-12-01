import type { FastifyInstance } from 'fastify';
import { nanoid } from 'nanoid';
import { z } from 'zod';
import { db } from '../db';
import { startJob } from '../jobs';
import { autoCut } from '../autocut';
import { runCommand, timelineWords } from '../commands';
import { exportTimeline } from '../render/export';
import { mediaUrl } from '../swipe/repo';
import { edlDuration, emptyEdl, EdlSchema, normaliseEdl } from '../../shared/edl';
import type { ExportRow } from '../../shared/types';

const rowToExport = (r: any): ExportRow => ({
  id: r.id,
  timeline_id: r.timeline_id,
  url: mediaUrl(r.path)!,
  srt: mediaUrl(r.srt_path ?? null),
  created_at: r.created_at,
  meta: JSON.parse(r.meta_json || '{}'),
});

export async function timelineRoutes(app: FastifyInstance) {
  app.get<{ Params: { id: string } }>('/api/timelines/:id', (req, reply) => {
    const r = db.prepare('SELECT * FROM timelines WHERE id=?').get(req.params.id) as any;
    if (!r) return reply.code(404).send({ error: 'Timeline not found' });
    const session = r.session_id ? (db.prepare('SELECT script_id FROM sessions WHERE id=?').get(r.session_id) as any) : null;
    const takes = r.session_id ? (db.prepare("SELECT COUNT(*) n FROM takes WHERE session_id=? AND status='ready'").get(r.session_id) as any).n : 0;
    return {
      id: r.id,
      name: r.name,
      project_id: r.project_id,
      session_id: r.session_id,
      script_id: session?.script_id ?? null,
      takes,
      rec: !!r.rec,
      edl: normaliseEdl(JSON.parse(r.edl_json || '{}')),
      exports: (db.prepare('SELECT * FROM exports WHERE timeline_id=? ORDER BY created_at DESC LIMIT 10').all(r.id) as any[]).map(rowToExport),
    };
  });

  app.put<{ Params: { id: string } }>('/api/timelines/:id/edl', (req, reply) => {
    const r = db.prepare('SELECT id FROM timelines WHERE id=?').get(req.params.id);
    if (!r) return reply.code(404).send({ error: 'Timeline not found' });
    const edl = EdlSchema.parse((req.body as any)?.edl);
    db.prepare('UPDATE timelines SET edl_json=?, duration=? WHERE id=?').run(JSON.stringify(edl), edlDuration(edl), req.params.id);
    return { ok: true, duration: edlDuration(edl) };
  });

  app.patch<{ Params: { id: string } }>('/api/timelines/:id', (req) => {
    const b = z.object({ name: z.string().min(1).max(160) }).parse(req.body);
    db.prepare('UPDATE timelines SET name=? WHERE id=?').run(b.name, req.params.id);
    return { ok: true };
  });

  app.post('/api/timelines', (req) => {
    const b = z.object({ project_id: z.string(), name: z.string().min(1).max(160), session_id: z.string().nullable().optional() }).parse(req.body);
    const id = nanoid(10);
    db.prepare('INSERT INTO timelines (id,project_id,session_id,name,edl_json,duration,rec) VALUES (?,?,?,?,?,0,0)').run(
      id,
      b.project_id,
      b.session_id ?? null,
      b.name,
      JSON.stringify(emptyEdl()),
    );
    return { id };
  });

  app.delete<{ Params: { id: string } }>('/api/timelines/:id', (req) => {
    db.prepare('DELETE FROM timelines WHERE id=?').run(req.params.id);
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/timelines/:id/autocut', (req) => {
    const b = z.object({ useClaude: z.boolean().optional() }).parse(req.body ?? {});
    return { job: startJob('autocut', (ctx) => autoCut(req.params.id, ctx, b)) };
  });

  app.post<{ Params: { id: string } }>('/api/timelines/:id/export', (req) => ({ job: startJob('export', (ctx) => exportTimeline(req.params.id, ctx)) }));

  app.get<{ Params: { id: string } }>('/api/timelines/:id/exports', (req) =>
    (db.prepare('SELECT * FROM exports WHERE timeline_id=? ORDER BY created_at DESC').all(req.params.id) as any[]).map(rowToExport),
  );
}

// ── AI edit commands ──
export async function commandRoutes(app: FastifyInstance) {
  app.post<{ Params: { id: string } }>('/api/timelines/:id/command', (req) => {
    const b = z
      .object({ command: z.string().min(3).max(1000), edl: z.unknown(), playhead: z.number().min(0), selection: z.object({ start: z.number(), end: z.number() }).nullable().default(null) })
      .parse(req.body);
    const edl = normaliseEdl(b.edl);
    return { job: startJob('edit-command', (ctx) => runCommand({ command: b.command, edl, playhead: b.playhead, selection: b.selection }, ctx)) };
  });
  // Re-resolve moments for an existing plan (e.g. after dropping more markers)
  app.post('/api/timelines/words', async (req) => {
    const b = z.object({ edl: z.unknown() }).parse(req.body);
    return timelineWords(normaliseEdl(b.edl), false);
  });
}
