import type { FastifyInstance } from 'fastify';
import fs from 'node:fs';
import path from 'node:path';
import { nanoid } from 'nanoid';
import { z } from 'zod';
import { db, getSetting, setSetting } from '../db';
import { config } from '../config';
import { startJob } from '../jobs';
import { ffmpegAvailable } from '../media/ffmpeg';
import { videoEncoder } from '../media/encoder';
import { cleanMarkers, getTakeRow, processTake, rawExt, rowToTake, takeDir, type StoredFile } from '../studio/takes';
import type { Preflight, StudioSetup } from '../../shared/types';

// Next expected chunk per take/camera, so a lost or reordered chunk is caught instead of
// silently corrupting the file.
const expected = new Map<string, number>();

export async function studioRoutes(app: FastifyInstance) {
  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: 128 * 1024 * 1024 }, (_req, body, done) => done(null, body));

  app.get('/api/preflight', async (): Promise<Preflight> => {
    let free = -1;
    try {
      const s = fs.statfsSync(config.dataDir);
      free = s.bavail * s.bsize;
    } catch {
      /* unsupported */
    }
    return { diskFreeBytes: free, dataDir: config.dataDir, ffmpeg: ffmpegAvailable(), videoEncoder: await videoEncoder() };
  });

  // Setup presets ("Last setup" is saved automatically by the Studio)
  const readSetups = (): Record<string, StudioSetup> => JSON.parse(getSetting('studio_setups', '{}'));
  app.get('/api/setups', () => readSetups());
  app.put<{ Params: { name: string } }>('/api/setups/:name', (req) => {
    const all = readSetups();
    all[req.params.name.slice(0, 60)] = req.body as StudioSetup;
    setSetting('studio_setups', JSON.stringify(all));
    return all;
  });
  app.delete<{ Params: { name: string } }>('/api/setups/:name', (req) => {
    const all = readSetups();
    delete all[req.params.name];
    setSetting('studio_setups', JSON.stringify(all));
    return all;
  });

  app.get<{ Params: { id: string } }>('/api/sessions/:id', (req, reply) => {
    const r = db
      .prepare(
        `SELECT s.*, (SELECT id FROM timelines t WHERE t.session_id = s.id ORDER BY created_at LIMIT 1) AS timeline_id
         FROM sessions s WHERE s.id=?`,
      )
      .get(req.params.id) as any;
    if (!r) return reply.code(404).send({ error: 'Session not found' });
    return { id: r.id, script_id: r.script_id, name: r.name, status: r.status, mode: r.mode, created_at: r.created_at, timeline_id: r.timeline_id };
  });

  app.get<{ Querystring: { session?: string } }>('/api/takes', (req) =>
    (db
      .prepare(`SELECT * FROM takes ${req.query.session ? 'WHERE session_id=@s' : ''} ORDER BY created_at DESC`)
      .all(req.query.session ? { s: req.query.session } : {}) as any[]).map(rowToTake),
  );

  app.post('/api/takes', (req, reply) => {
    const b = z
      .object({
        session_id: z.string(),
        mime: z.string().max(100),
        cams: z.array(z.object({ cam: z.number().int().min(1).max(8), label: z.string().max(120) })).min(1).max(8),
        settings: z.record(z.string(), z.unknown()).default({}),
        started_at: z.string().optional(),
      })
      .parse(req.body);
    const session = db.prepare('SELECT * FROM sessions WHERE id=?').get(b.session_id) as any;
    if (!session) return reply.code(404).send({ error: 'Session not found' });
    const idx = ((db.prepare('SELECT COALESCE(MAX(idx),0) m FROM takes WHERE session_id=?').get(b.session_id) as any).m as number) + 1;
    const timeline = db.prepare('SELECT id FROM timelines WHERE session_id=? ORDER BY created_at LIMIT 1').get(b.session_id) as any;
    const dir = takeDir(b.session_id, idx);
    fs.mkdirSync(dir, { recursive: true });
    const files: StoredFile[] = b.cams.map((c) => {
      const raw = path.join(dir, `cam${c.cam}.raw.${rawExt(b.mime)}`);
      fs.writeFileSync(raw, '');
      return { cam: c.cam, label: c.label, raw, mp4: null };
    });
    const id = nanoid(10);
    db.prepare('INSERT INTO takes (id,session_id,timeline_id,idx,started_at,status,files_json,settings_json) VALUES (?,?,?,?,?,?,?,?)').run(
      id,
      b.session_id,
      timeline?.id ?? null,
      idx,
      b.started_at ?? new Date().toISOString(),
      'recording',
      JSON.stringify(files),
      JSON.stringify({ ...b.settings, mime: b.mime }),
    );
    for (const c of b.cams) expected.set(`${id}:${c.cam}`, 0);
    return rowToTake(getTakeRow(id));
  });

  // Recording is streamed in ~1 s chunks and appended, so a crash loses at most a second.
  app.post<{ Params: { id: string }; Querystring: { cam: string; seq: string } }>('/api/takes/:id/chunk', (req, reply) => {
    const row = getTakeRow(req.params.id);
    if (!row || row.status !== 'recording') return reply.code(409).send({ error: 'Take is not recording' });
    const cam = Number(req.query.cam);
    const seq = Number(req.query.seq);
    const key = `${row.id}:${cam}`;
    const want = expected.get(key) ?? 0;
    if (seq !== want) return reply.code(409).send({ error: `Chunk ${seq} out of order (expected ${want})` });
    const f = (JSON.parse(row.files_json) as StoredFile[]).find((x) => x.cam === cam);
    if (!f) return reply.code(400).send({ error: 'Unknown camera' });
    fs.appendFileSync(f.raw, req.body as Buffer);
    expected.set(key, want + 1);
    return { ok: true, bytes: fs.statSync(f.raw).size };
  });

  app.post<{ Params: { id: string } }>('/api/takes/:id/finish', (req, reply) => {
    const row = getTakeRow(req.params.id);
    if (!row) return reply.code(404).send({ error: 'Take not found' });
    const b = z
      .object({
        duration: z.number().min(0),
        markers: z
          .array(z.object({ t: z.number(), kind: z.enum(['shot', 'slate', 'mark']), shot: z.number().int().optional(), label: z.string().max(200).optional() }))
          .default([]),
      })
      .parse(req.body);
    db.prepare("UPDATE takes SET status='processing', duration=?, markers_json=? WHERE id=?").run(b.duration, JSON.stringify(cleanMarkers(b.markers)), row.id);
    for (const k of [...expected.keys()]) if (k.startsWith(`${row.id}:`)) expected.delete(k);
    return { job: startJob('take-process', (ctx) => processTake(row.id, ctx)) };
  });

  // Re-run processing (e.g. with different mixer settings). Originals are untouched.
  app.post<{ Params: { id: string } }>('/api/takes/:id/reprocess', (req, reply) => {
    const row = getTakeRow(req.params.id);
    if (!row) return reply.code(404).send({ error: 'Take not found' });
    const b = z.object({ mixer: z.record(z.string(), z.unknown()).optional() }).parse(req.body ?? {});
    if (b.mixer) {
      const s = JSON.parse(row.settings_json);
      db.prepare('UPDATE takes SET settings_json=? WHERE id=?').run(JSON.stringify({ ...s, mixer: { ...(s.mixer ?? {}), ...b.mixer } }), row.id);
    }
    db.prepare("UPDATE takes SET status='processing' WHERE id=?").run(row.id);
    return { job: startJob('take-process', (ctx) => processTake(row.id, ctx)) };
  });

  app.delete<{ Params: { id: string } }>('/api/takes/:id', (req) => {
    const row = getTakeRow(req.params.id);
    if (row) {
      const files: StoredFile[] = JSON.parse(row.files_json);
      if (files[0]) fs.rmSync(path.dirname(files[0].raw), { recursive: true, force: true });
      db.prepare("DELETE FROM assets WHERE kind='take' AND json_extract(meta_json,'$.take_id')=?").run(row.id);
      db.prepare('DELETE FROM takes WHERE id=?').run(row.id);
    }
    return { ok: true };
  });
}
