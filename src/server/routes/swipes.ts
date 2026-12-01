import type { FastifyInstance } from 'fastify';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { nanoid } from 'nanoid';
import { z } from 'zod';
import { db } from '../db';
import { startJob } from '../jobs';
import { analyzeSwipe } from '../swipe/analyze';
import { getSwipe, rowToSwipe, swipeDir, updateSwipe } from '../swipe/repo';
import { kitId } from '../../shared/stats';

function createSwipe(p: { url?: string | null; title: string; brand_id?: string | null }) {
  const id = nanoid(10);
  db.prepare('INSERT INTO swipes (id,kit_id,url,title,brand_id,status) VALUES (?,?,?,?,?,?)').run(
    id,
    kitId(`${p.url ?? p.title}:${id}`),
    p.url ?? null,
    p.title,
    p.brand_id ?? null,
    'pending',
  );
  return id;
}

export async function swipeRoutes(app: FastifyInstance) {
  app.get<{ Querystring: { brand?: string; q?: string } }>('/api/swipes', (req) => {
    const { brand, q } = req.query;
    const where: string[] = [];
    const args: any = {};
    if (brand) {
      where.push('brand_id=@brand');
      args.brand = brand;
    }
    if (q) {
      where.push('(title LIKE @q OR creator LIKE @q OR kit_id LIKE @q)');
      args.q = `%${q.replace(/^@/, '')}%`;
    }
    const rows = db
      .prepare(`SELECT * FROM swipes ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY created_at DESC`)
      .all(args);
    return rows.map(rowToSwipe);
  });

  app.get<{ Params: { id: string } }>('/api/swipes/:id', (req, reply) => getSwipe(req.params.id) ?? reply.code(404).send({ error: 'Not found' }));

  // Analyze from URL
  app.post('/api/swipes', (req) => {
    const b = z.object({ url: z.string().url(), brand_id: z.string().nullable().optional() }).parse(req.body);
    const id = createSwipe({ url: b.url, title: 'Analyzing…', brand_id: b.brand_id });
    const job = startJob('swipe-analyze', (ctx) => analyzeSwipe({ id, url: b.url }, ctx));
    return { id, job };
  });

  // Analyze an uploaded file (multipart, field "file")
  app.post('/api/swipes/upload', async (req, reply) => {
    const part = await req.file();
    if (!part) return reply.code(400).send({ error: 'No file' });
    const brand = (part.fields.brand_id as any)?.value || null;
    const title = path.parse(part.filename).name;
    const id = createSwipe({ title, brand_id: brand });
    const dir = swipeDir(id);
    fs.mkdirSync(dir, { recursive: true });
    const dest = path.join(dir, `source${path.extname(part.filename) || '.mp4'}`);
    await pipeline(part.file, fs.createWriteStream(dest));
    const job = startJob('swipe-analyze', (ctx) => analyzeSwipe({ id, file: dest }, ctx));
    return { id, job };
  });

  // Analyze a file already on disk (Electron drag-and-drop gives us a path)
  app.post('/api/swipes/from-path', (req) => {
    const b = z.object({ path: z.string(), brand_id: z.string().nullable().optional() }).parse(req.body);
    if (!fs.existsSync(b.path)) throw new Error('File not found');
    const id = createSwipe({ title: path.parse(b.path).name, brand_id: b.brand_id });
    const dir = swipeDir(id);
    fs.mkdirSync(dir, { recursive: true });
    const dest = path.join(dir, `source${path.extname(b.path)}`);
    fs.copyFileSync(b.path, dest); // originals are never touched
    const job = startJob('swipe-analyze', (ctx) => analyzeSwipe({ id, file: dest }, ctx));
    return { id, job };
  });

  app.post<{ Params: { id: string } }>('/api/swipes/:id/reanalyze', (req, reply) => {
    const s = getSwipe(req.params.id);
    if (!s) return reply.code(404).send({ error: 'Not found' });
    const { threshold } = z.object({ threshold: z.number().min(0.02).max(0.9).optional() }).parse(req.body ?? {});
    const dir = swipeDir(s.id);
    const src = fs.readdirSync(dir).find((f) => f.startsWith('source.') && !f.endsWith('.json'));
    const job = startJob('swipe-analyze', (ctx) =>
      analyzeSwipe({ id: s.id, file: src ? path.join(dir, src) : null, url: src ? null : s.url, threshold }, ctx),
    );
    return { id: s.id, job };
  });

  app.patch<{ Params: { id: string } }>('/api/swipes/:id', (req, reply) => {
    if (!getSwipe(req.params.id)) return reply.code(404).send({ error: 'Not found' });
    const b = z
      .object({
        title: z.string().max(200),
        creator: z.string().max(100).nullable(),
        folder: z.string().max(200),
        tags: z.array(z.string().max(40)).max(30),
        bookmarked: z.boolean(),
        brand_id: z.string().nullable(),
      })
      .partial()
      .parse(req.body);
    const patch: Record<string, unknown> = { ...b };
    if (b.tags) patch.tags = JSON.stringify(b.tags);
    if (b.bookmarked !== undefined) patch.bookmarked = b.bookmarked ? 1 : 0;
    updateSwipe(req.params.id, patch);
    return getSwipe(req.params.id);
  });

  app.delete<{ Params: { id: string } }>('/api/swipes/:id', (req) => {
    db.prepare('DELETE FROM swipes WHERE id=?').run(req.params.id);
    fs.rmSync(swipeDir(req.params.id), { recursive: true, force: true });
    return { ok: true };
  });
}
