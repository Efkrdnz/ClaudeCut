import type { FastifyInstance } from 'fastify';
import { nanoid } from 'nanoid';
import { z } from 'zod';
import { db } from '../db';
import { readResource } from '../config';
import { claudeJson } from '../ai/claude';
import type { Brand, VoiceCheckResult } from '../../shared/types';

const rowToBrand = (r: any): Brand => ({
  id: r.id,
  name: r.name,
  slug: r.slug,
  logo: r.logo,
  voice_md: r.voice_md,
  colors: JSON.parse(r.colors_json),
  fonts: JSON.parse(r.fonts_json),
});

const slugify = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

const BrandBody = z.object({
  name: z.string().min(1).max(60),
  slug: z.string().max(60).optional(),
  logo: z.string().max(400).nullable().optional(),
  voice_md: z.string().max(50_000).optional(),
  colors: z.object({ primary: z.string(), accent: z.string() }).optional(),
  fonts: z.object({ heading: z.string(), body: z.string() }).optional(),
});

export async function brandRoutes(app: FastifyInstance) {
  app.get('/api/brands', () => db.prepare('SELECT * FROM brands ORDER BY sort, name').all().map(rowToBrand));

  app.post('/api/brands', (req) => {
    const b = BrandBody.parse(req.body);
    const id = nanoid(10);
    const sort = (db.prepare('SELECT COALESCE(MAX(sort),0)+1 s FROM brands').get() as any).s;
    db.prepare('INSERT INTO brands (id,name,slug,logo,voice_md,colors_json,fonts_json,sort) VALUES (?,?,?,?,?,?,?,?)').run(
      id,
      b.name,
      b.slug || slugify(b.name),
      b.logo ?? b.name.slice(0, 2).toUpperCase(),
      b.voice_md ?? `# ${b.name} voice\n\n- \n`,
      JSON.stringify(b.colors ?? { primary: '#f5a623', accent: '#1b1f24' }),
      JSON.stringify(b.fonts ?? { heading: 'Inter', body: 'Inter' }),
      sort,
    );
    return rowToBrand(db.prepare('SELECT * FROM brands WHERE id=?').get(id));
  });

  app.put<{ Params: { id: string } }>('/api/brands/:id', (req, reply) => {
    const cur = db.prepare('SELECT * FROM brands WHERE id=?').get(req.params.id) as any;
    if (!cur) return reply.code(404).send({ error: 'Brand not found' });
    const b = BrandBody.partial().parse(req.body);
    const next = { ...rowToBrand(cur), ...b };
    db.prepare('UPDATE brands SET name=?,slug=?,logo=?,voice_md=?,colors_json=?,fonts_json=? WHERE id=?').run(
      next.name,
      next.slug || slugify(next.name),
      next.logo,
      next.voice_md,
      JSON.stringify(next.colors),
      JSON.stringify(next.fonts),
      req.params.id,
    );
    return rowToBrand(db.prepare('SELECT * FROM brands WHERE id=?').get(req.params.id));
  });

  app.delete<{ Params: { id: string } }>('/api/brands/:id', (req) => {
    db.prepare('DELETE FROM brands WHERE id=?').run(req.params.id);
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/brands/:id/voice-check', async (req, reply) => {
    const cur = db.prepare('SELECT * FROM brands WHERE id=?').get(req.params.id) as any;
    if (!cur) return reply.code(404).send({ error: 'Brand not found' });
    const { script } = z.object({ script: z.string().min(1).max(20_000) }).parse(req.body);
    const prompt = readResource('prompts/voice-check.md')
      .replace('{{BRAND}}', cur.name)
      .replace('{{VOICE}}', cur.voice_md || '(no voice guide written yet)')
      .replace('{{SCRIPT}}', script);
    const result = await claudeJson<VoiceCheckResult>({
      task: 'voice-check',
      tier: 'smart',
      system: 'You are a precise brand-voice editor for short-form video scripts.',
      prompt,
      schema: JSON.parse(readResource('schemas/voice-check.json')),
    });
    return result;
  });
}
