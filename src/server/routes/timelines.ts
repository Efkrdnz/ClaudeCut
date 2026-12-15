import type { FastifyInstance } from 'fastify';
import { nanoid } from 'nanoid';
import { z } from 'zod';
import { db } from '../db';
import { startJob } from '../jobs';
import { autoCut } from '../autocut';
import { runCommand, cleanupSources, timelineWords, timelineAudioEvents } from '../commands';
import { followForGraphic } from '../render/follow';
import type { EditPlan } from '../../shared/fxbuild';
import { exportTimeline } from '../render/export';
import { mediaUrl } from '../swipe/repo';
import { edlDuration, emptyEdl, EdlSchema, newId, normaliseEdl } from '../../shared/edl';
import { rowToAsset } from './assets';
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

  // New edit from an imported video: format from its shape, V1 picture + A1 sound linked, ready to cut.
  app.post('/api/timelines/from-asset', (req, reply) => {
    const b = z.object({ project_id: z.string(), asset_id: z.string(), name: z.string().max(160).optional() }).parse(req.body);
    const row = db.prepare('SELECT * FROM assets WHERE id=?').get(b.asset_id) as any;
    if (!row) return reply.code(404).send({ error: 'Video not found' });
    const a = rowToAsset(row);
    if (!a.duration || !a.width) return reply.code(400).send({ error: 'That file has no readable video (is it a video file?).' });
    const r = a.width / (a.height || 1);
    const [width, height] = r > 1.2 ? [1920, 1080] : r < 0.85 ? [1080, 1920] : r < 1.05 ? [1080, 1080] : [1920, 1080];
    const link = newId();
    const clips = [
      { id: newId(), lane: 'V1', start: 0, duration: a.duration, src: a.url, in: 0, muted: true, linkId: link, name: a.name },
      ...(a.hasAudio ? [{ id: newId(), lane: 'A1', start: 0, duration: a.duration, src: a.url, in: 0, linkId: link, name: `${a.name} audio` }] : []),
    ];
    const edl = normaliseEdl({ ...emptyEdl(), width, height, clips });
    const id = nanoid(10);
    db.prepare('INSERT INTO timelines (id,project_id,session_id,name,edl_json,duration,rec) VALUES (?,?,?,?,?,?,0)').run(
      id,
      b.project_id,
      null,
      b.name?.trim() || a.name,
      JSON.stringify(edl),
      edlDuration(edl),
    );
    return { id, width, height };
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
      .object({
        command: z.string().min(1).max(2000),
        edl: z.unknown(),
        playhead: z.number().min(0),
        selection: z.object({ start: z.number(), end: z.number() }).nullable().default(null),
        selectedIds: z.array(z.string()).max(500).default([]),
        plan: z.record(z.string(), z.unknown()).optional(), // a saved recipe
        history: z
          .array(z.object({ role: z.enum(['user', 'assistant']), text: z.string().max(4000), status: z.enum(['applied', 'dismissed', 'pending', 'answer', 'error']).optional(), plan: z.unknown().optional() }))
          .max(40)
          .default([]),
      })
      .parse(req.body);
    const edl = normaliseEdl(b.edl);
    return {
      job: startJob('edit-command', (ctx) =>
        runCommand({ command: b.command, edl, playhead: b.playhead, selection: b.selection, selectedIds: b.selectedIds, plan: b.plan as unknown as EditPlan | undefined, history: b.history, timelineId: req.params.id }, ctx),
      ),
    };
  });
  // Beats / bars / hits / drops between two times (for graphics that react to the music, counters on beats)
  app.post('/api/timelines/audio-events', (req) => {
    const b = z.object({ edl: z.unknown(), event: z.enum(['beat', 'downbeat', 'hit', 'drop']), from: z.number().min(0), to: z.number().positive() }).parse(req.body);
    const edl = normaliseEdl(b.edl);
    return { job: startJob('audio-events', (ctx) => timelineAudioEvents(edl, b.event, b.from, b.to, ctx)) };
  });
  // A graphic that follows something: track the box drawn on the output frame through the footage
  app.post('/api/mg/follow', (req) => {
    const r = z.object({ x: z.number(), y: z.number(), w: z.number().positive(), h: z.number().positive() });
    const b = z.object({ edl: z.unknown(), from: z.number().min(0), to: z.number().positive(), at: z.number().min(0), box: r }).parse(req.body);
    const edl = normaliseEdl(b.edl);
    return { job: startJob('mg-follow', (ctx) => followForGraphic(edl, b.from, b.to, b.at, b.box, ctx)) };
  });
  // The AI chat of a timeline (kept with it)
  app.get<{ Params: { id: string } }>('/api/timelines/:id/chat', (req) => {
    const r = db.prepare('SELECT messages_json FROM chats WHERE timeline_id=?').get(req.params.id) as { messages_json: string } | undefined;
    return { messages: r ? JSON.parse(r.messages_json) : [] };
  });
  app.put<{ Params: { id: string } }>('/api/timelines/:id/chat', (req, reply) => {
    const b = z.object({ messages: z.array(z.record(z.string(), z.unknown())).max(300) }).parse(req.body);
    if (!db.prepare('SELECT 1 FROM timelines WHERE id=?').get(req.params.id)) return reply.code(404).send({ error: 'Not found' });
    const json = JSON.stringify(b.messages);
    if (json.length > 8_000_000) return reply.code(413).send({ error: 'Chat too long' });
    db.prepare('INSERT INTO chats (timeline_id, messages_json) VALUES (?,?) ON CONFLICT(timeline_id) DO UPDATE SET messages_json=excluded.messages_json').run(req.params.id, json);
    return { ok: true };
  });
  // Clean-up without Claude: words + waveform of the main video
  app.post('/api/timelines/cleanup-sources', (req) => {
    const b = z.object({ edl: z.unknown(), words: z.boolean().default(true) }).parse(req.body);
    const edl = normaliseEdl(b.edl);
    return { job: startJob('cleanup', (ctx) => cleanupSources(edl, b.words, ctx)) };
  });
  // Re-resolve moments for an existing plan (e.g. after dropping more markers)
  app.post('/api/timelines/words', async (req) => {
    const b = z.object({ edl: z.unknown() }).parse(req.body);
    return timelineWords(normaliseEdl(b.edl), false);
  });
}
