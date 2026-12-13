import type { FastifyInstance } from 'fastify';
import { nanoid } from 'nanoid';
import { z } from 'zod';
import fs from 'node:fs';
import path from 'node:path';
import { db, setSetting, tx } from '../db';
import { removeAsset } from './assets';
import { emptyEdl } from '../../shared/edl';
import { config } from '../config';
import { getJob } from '../jobs';
import { usageSummary } from '../ai/usage';
import { claudeStatus } from '../ai/claude';
import { geminiAvailable, geminiModel } from '../ai/gemini';
import { whisperAvailable } from '../transcribe';
import { ffmpegAvailable, ffmpegPath, ffmpegStatus } from '../media/ffmpeg';
import { ytdlpPath } from '../ingest/ytdlp';
import { DEFAULT_LAYOUT, type Project, type ProviderStatus } from '../../shared/types';

const rowToProject = (r: any): Project => ({
  id: r.id,
  name: r.name,
  brand_id: r.brand_id,
  layout: { ...DEFAULT_LAYOUT, ...JSON.parse(r.layout_json) },
});

const Layout = z.object({
  left: z.string(),
  middle: z.string(),
  right: z.string(),
  collapsed: z.boolean(),
});

export async function coreRoutes(app: FastifyInstance) {
  app.get('/api/status', (): ProviderStatus => ({
    claude: claudeStatus(),
    gemini: { available: geminiAvailable(), model: geminiModel() },
    whisper: {
      available: whisperAvailable(),
      detail: whisperAvailable() ? config.whisper.model : 'Set WHISPER_CPP_PATH and WHISPER_MODEL_PATH',
    },
    ffmpeg: { available: ffmpegAvailable(), path: ffmpegStatus === 'downloading' ? 'downloading ffmpeg…' : ffmpegPath },
    ytdlp: { available: !!ytdlpPath(), path: ytdlpPath() },
  }));

  app.get('/api/usage', () => usageSummary());
  app.put('/api/usage/budget', (req) => {
    const { budget } = z.object({ budget: z.number().int().positive() }).parse(req.body);
    setSetting('token_budget', String(budget));
    return usageSummary();
  });

  app.get<{ Params: { id: string } }>('/api/jobs/:id', (req, reply) => getJob(req.params.id) ?? reply.code(404).send({ error: 'No such job' }));

  app.get('/api/projects', () => db.prepare('SELECT * FROM projects ORDER BY created_at DESC').all().map(rowToProject));

  app.post('/api/projects', (req) => {
    const b = z.object({ name: z.string().min(1).max(120), brand_id: z.string().nullable().optional() }).parse(req.body);
    const id = nanoid(10);
    tx(() => {
      db.prepare('INSERT INTO projects (id,name,brand_id,layout_json) VALUES (?,?,?,?)').run(id, b.name, b.brand_id ?? null, JSON.stringify(DEFAULT_LAYOUT));
      // opens straight into an empty sequence, like any editor
      db.prepare('INSERT INTO timelines (id,project_id,session_id,name,edl_json,duration,rec) VALUES (?,?,?,?,?,0,0)').run(nanoid(10), id, null, 'Sequence 1', JSON.stringify(emptyEdl()));
    });
    return rowToProject(db.prepare('SELECT * FROM projects WHERE id=?').get(id));
  });

  // Delete a project: its sequences, their exports, and the media imported into it (unless another project uses a file)
  app.delete<{ Params: { id: string } }>('/api/projects/:id', (req, reply) => {
    const id = req.params.id;
    if (!db.prepare('SELECT 1 FROM projects WHERE id=?').get(id)) return reply.code(404).send({ error: 'Not found' });
    const others = (db.prepare('SELECT edl_json FROM timelines WHERE project_id IS NOT ? ').all(id) as { edl_json: string }[]).map((t) => t.edl_json);
    const media = db.prepare('SELECT * FROM assets WHERE project_id=?').all(id) as { id: string; path: string }[];
    const exports = db.prepare('SELECT e.path FROM exports e JOIN timelines t ON t.id = e.timeline_id WHERE t.project_id=?').all(id) as { path: string }[];
    let files = 0;
    tx(() => {
      for (const a of media) {
        const name = path.basename(a.path);
        if (others.some((j) => j.includes(name))) db.prepare('UPDATE assets SET project_id=NULL WHERE id=?').run(a.id);
        else {
          removeAsset(a);
          files++;
        }
      }
      db.prepare('DELETE FROM projects WHERE id=?').run(id);
    });
    for (const e of exports) fs.rmSync(e.path, { force: true });
    return { ok: true, files };
  });

  app.put<{ Params: { id: string } }>('/api/projects/:id', (req, reply) => {
    const cur = db.prepare('SELECT * FROM projects WHERE id=?').get(req.params.id) as any;
    if (!cur) return reply.code(404).send({ error: 'Not found' });
    const b = z
      .object({ name: z.string().min(1).max(120), brand_id: z.string().nullable(), layout: Layout })
      .partial()
      .parse(req.body);
    const p = rowToProject(cur);
    db.prepare('UPDATE projects SET name=?, brand_id=?, layout_json=? WHERE id=?').run(
      b.name ?? p.name,
      b.brand_id === undefined ? p.brand_id : b.brand_id,
      JSON.stringify(b.layout ?? p.layout),
      req.params.id,
    );
    return rowToProject(db.prepare('SELECT * FROM projects WHERE id=?').get(req.params.id));
  });
}
