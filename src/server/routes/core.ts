import type { FastifyInstance } from 'fastify';
import { nanoid } from 'nanoid';
import { z } from 'zod';
import { db, setSetting } from '../db';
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
    db.prepare('INSERT INTO projects (id,name,brand_id,layout_json) VALUES (?,?,?,?)').run(id, b.name, b.brand_id ?? null, JSON.stringify(DEFAULT_LAYOUT));
    return rowToProject(db.prepare('SELECT * FROM projects WHERE id=?').get(id));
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
