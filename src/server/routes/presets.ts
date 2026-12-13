import type { FastifyInstance } from 'fastify';
import { nanoid } from 'nanoid';
import { z } from 'zod';
import { db } from '../db';
import { startJob } from '../jobs';
import { designTransition } from '../ai/transitions';
import { designGraphic } from '../ai/graphics';
import { MgSchema } from '../../shared/mg';
import { PRESET_KINDS, PresetDataSchemas, sanitizeTransDef, type Preset, type PresetKind } from '../../shared/presets';
import { TransDefSchema } from '../../shared/fx';

const row = (r: any): Preset => ({ id: r.id, kind: r.kind, name: r.name, data: JSON.parse(r.data_json), source: r.source, created_at: r.created_at });

/** Validated preset data (transitions are also made seamless). */
export function presetData(kind: PresetKind, data: unknown) {
  const d = PresetDataSchemas[kind].parse(data) as any;
  if (kind === 'transition') d.def = sanitizeTransDef(d.def);
  return d;
}

export function savePreset(kind: PresetKind, name: string, data: unknown, source: 'user' | 'ai' = 'user'): Preset {
  const id = nanoid(10);
  db.prepare('INSERT INTO presets (id,kind,name,data_json,source) VALUES (?,?,?,?,?)').run(id, kind, name.slice(0, 60), JSON.stringify(presetData(kind, data)), source);
  return row(db.prepare('SELECT * FROM presets WHERE id=?').get(id));
}

export async function presetRoutes(app: FastifyInstance) {
  app.get('/api/presets', (req) => {
    const q = z.object({ kind: z.enum(PRESET_KINDS).optional() }).parse(req.query);
    const rows = q.kind ? db.prepare('SELECT * FROM presets WHERE kind=? ORDER BY created_at DESC, rowid DESC').all(q.kind) : db.prepare('SELECT * FROM presets ORDER BY created_at DESC, rowid DESC').all();
    return rows.map(row);
  });
  app.post('/api/presets', (req) => {
    const b = z.object({ kind: z.enum(PRESET_KINDS), name: z.string().min(1).max(60), data: z.unknown(), source: z.enum(['user', 'ai']).default('user') }).parse(req.body);
    return savePreset(b.kind, b.name, b.data, b.source);
  });
  app.patch<{ Params: { id: string } }>('/api/presets/:id', (req, reply) => {
    const b = z.object({ name: z.string().min(1).max(60).optional(), data: z.unknown().optional() }).parse(req.body);
    const cur = db.prepare('SELECT * FROM presets WHERE id=?').get(req.params.id) as any;
    if (!cur) return reply.code(404).send({ error: 'Preset not found' });
    if (b.name) db.prepare('UPDATE presets SET name=? WHERE id=?').run(b.name, cur.id);
    if (b.data !== undefined) db.prepare('UPDATE presets SET data_json=? WHERE id=?').run(JSON.stringify(presetData(cur.kind, b.data)), cur.id);
    return row(db.prepare('SELECT * FROM presets WHERE id=?').get(cur.id));
  });
  app.delete<{ Params: { id: string } }>('/api/presets/:id', (req) => {
    db.prepare('DELETE FROM presets WHERE id=?').run(req.params.id);
    return { ok: true };
  });
  // Claude designs a motion graphic (or changes one); saved in My graphics unless save=false
  app.post('/api/ai/graphic', (req) => {
    const b = z
      .object({
        description: z.string().min(3).max(1000),
        base: z.object({ mg: MgSchema, duration: z.number() }).nullable().default(null),
        w: z.number().int().min(16).max(8192).default(1920),
        h: z.number().int().min(16).max(8192).default(1080),
        save: z.boolean().default(true),
      })
      .parse(req.body);
    return {
      job: startJob('ai-graphic', async (ctx) => {
        ctx.step(b.base ? 'Claude is changing the graphic' : 'Claude is designing the graphic', 0.2);
        const g = await designGraphic(b.description, { base: b.base, w: b.w, h: b.h });
        const preset = b.save ? savePreset('graphic', g.name, { mg: g.mg, duration: g.duration }, 'ai') : null;
        return { ...g, preset };
      }),
    };
  });
  // Claude designs a transition (optionally changing one); saved as a preset right away unless save=false
  app.post('/api/ai/transition', (req) => {
    const b = z
      .object({ description: z.string().min(3).max(600), base: z.object({ def: TransDefSchema, duration: z.number() }).nullable().default(null), save: z.boolean().default(true) })
      .parse(req.body);
    return {
      job: startJob('ai-transition', async (ctx) => {
        ctx.step('Claude is designing the transition', 0.2);
        const t = await designTransition(b.description, b.base);
        const preset = b.save ? savePreset('transition', t.def.name, { def: t.def, duration: t.duration }, 'ai') : null;
        return { ...t, preset };
      }),
    };
  });
}
