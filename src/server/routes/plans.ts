/** Video plans (analyse links → script + shot list), building a sequence from one, and text to speech. */
import type { FastifyInstance } from 'fastify';
import { nanoid } from 'nanoid';
import path from 'node:path';
import { z } from 'zod';
import { db } from '../db';
import { startJob } from '../jobs';
import { makePlan } from '../planner/plan';
import { speak } from '../ai/tts';
import { addAssetFile } from './assets';
import { buildPlanEdl, planLength, VIDEO_KINDS, type VideoPlan } from '../../shared/plan';
import { edlDuration } from '../../shared/edl';

const InputSchema = z.object({
  links: z.array(z.string().max(500)).max(12),
  notes: z.string().max(20_000).default(''),
  kind: z.enum(VIDEO_KINDS.map((k) => k.id) as [string, ...string[]]),
  length: z.number().min(10).max(1200),
  voice: z.enum(['tts', 'mic', 'none']),
  ttsVoice: z.string().max(40).default('Puck'),
  ttsStyle: z.string().max(300).default('hype'),
});

const row = (id: string) => db.prepare('SELECT * FROM plans WHERE id=?').get(id) as { id: string; project_id: string; name: string; plan_json: string; sources_text: string; updated_at: string } | undefined;
const summary = (r: { id: string; name: string; plan_json: string; updated_at: string }) => {
  const p = JSON.parse(r.plan_json) as VideoPlan;
  return { id: r.id, name: r.name, updated_at: r.updated_at, kind: p.input.kind, shots: p.shots.length, recorded: p.shots.filter((s) => s.clip).length, length: Math.round(planLength(p)) };
};

export async function planRoutes(app: FastifyInstance) {
  app.get<{ Querystring: { project: string } }>('/api/plans', (req) => {
    const rows = db.prepare('SELECT id,name,plan_json,updated_at FROM plans WHERE project_id=? ORDER BY updated_at DESC').all(req.query.project) as any[];
    return rows.map(summary);
  });
  app.get<{ Params: { id: string } }>('/api/plans/:id', (req, reply) => {
    const r = row(req.params.id);
    if (!r) return reply.code(404).send({ error: 'Plan not found' });
    return { id: r.id, name: r.name, project_id: r.project_id, plan: JSON.parse(r.plan_json) as VideoPlan };
  });
  // edits from the app: script text, clips and voice-overs attached, name
  app.put<{ Params: { id: string } }>('/api/plans/:id', (req, reply) => {
    const r = row(req.params.id);
    if (!r) return reply.code(404).send({ error: 'Plan not found' });
    const b = z.object({ plan: z.record(z.string(), z.unknown()).optional(), name: z.string().min(1).max(120).optional() }).parse(req.body);
    db.prepare("UPDATE plans SET plan_json=?, name=?, updated_at=datetime('now') WHERE id=?").run(b.plan ? JSON.stringify(b.plan) : r.plan_json, b.name ?? r.name, r.id);
    return { ok: true };
  });
  app.delete<{ Params: { id: string } }>('/api/plans/:id', (req) => {
    db.prepare('DELETE FROM plans WHERE id=?').run(req.params.id);
    return { ok: true };
  });

  // Read the links and plan the video (a new plan)
  app.post('/api/plans', (req, reply) => {
    const b = z.object({ project: z.string(), input: InputSchema }).parse(req.body);
    if (!db.prepare('SELECT 1 FROM projects WHERE id=?').get(b.project)) return reply.code(404).send({ error: 'Project not found' });
    const input = { ...b.input, links: b.input.links.map((l) => l.trim()).filter(Boolean) } as VideoPlan['input'];
    if (!input.links.length && !input.notes.trim()) return reply.code(400).send({ error: 'Paste at least one link, or describe the project in the notes.' });
    return {
      job: startJob('video-plan', async (ctx) => {
        const { plan, sourcesText } = await makePlan(input, ctx);
        const id = nanoid(10);
        db.prepare('INSERT INTO plans (id,project_id,name,plan_json,sources_text) VALUES (?,?,?,?,?)').run(id, b.project, (plan.analysis.name || plan.title).slice(0, 120), JSON.stringify(plan), sourcesText);
        return { id };
      }),
    };
  });
  // Change a plan ("shorter", "more about the casino", "add a crafting tutorial part"), or re-plan with new settings
  app.post<{ Params: { id: string } }>('/api/plans/:id/revise', (req, reply) => {
    const r = row(req.params.id);
    if (!r) return reply.code(404).send({ error: 'Plan not found' });
    const b = z.object({ change: z.string().max(2000).default(''), input: InputSchema.optional(), plan: z.record(z.string(), z.unknown()).optional() }).parse(req.body);
    const prev = (b.plan ?? JSON.parse(r.plan_json)) as VideoPlan;
    const input = (b.input ? { ...b.input, links: b.input.links.map((l) => l.trim()).filter(Boolean) } : prev.input) as VideoPlan['input'];
    return {
      job: startJob('video-plan', async (ctx) => {
        const change = b.change.trim() || 'Re-plan it with the new settings (kind, length, narration).';
        const { plan, sourcesText } = await makePlan(input, ctx, { prev, prevText: r.sources_text, change });
        db.prepare("UPDATE plans SET plan_json=?, sources_text=?, updated_at=datetime('now') WHERE id=?").run(JSON.stringify(plan), sourcesText, r.id);
        return { id: r.id };
      }),
    };
  });
  // Lay the plan out as a new sequence in the project
  app.post<{ Params: { id: string } }>('/api/plans/:id/build', (req, reply) => {
    const r = row(req.params.id);
    if (!r) return reply.code(404).send({ error: 'Plan not found' });
    const p = JSON.parse(r.plan_json) as VideoPlan;
    const size = p.input.kind === 'short' ? { w: 1080, h: 1920 } : { w: 1920, h: 1080 };
    const edl = buildPlanEdl(p, size);
    const base = `${p.title || r.name}`.slice(0, 140);
    const n = (db.prepare('SELECT COUNT(*) AS n FROM timelines WHERE project_id=? AND name LIKE ?').get(r.project_id, `${base}%`) as { n: number }).n;
    const id = nanoid(10);
    db.prepare('INSERT INTO timelines (id,project_id,session_id,name,edl_json,duration,rec) VALUES (?,?,?,?,?,?,0)').run(id, r.project_id, null, n ? `${base} (${n + 1})` : base, JSON.stringify(edl), edlDuration(edl));
    db.prepare("UPDATE plans SET plan_json=?, updated_at=datetime('now') WHERE id=?").run(JSON.stringify({ ...p, timelineId: id }), r.id);
    return { timelineId: id, missing: p.shots.filter((s) => !s.clip).length };
  });

  // Text to speech (Gemini) → a Voice asset in the project
  app.post('/api/tts', (req) => {
    const b = z.object({ text: z.string().min(1).max(5000), voice: z.string().max(40), style: z.string().max(300).optional(), project: z.string().nullable().optional(), name: z.string().max(120).optional() }).parse(req.body);
    return {
      job: startJob('tts', async (ctx) => {
        ctx.step('Speaking', 0.2);
        const s = await speak(b.text, b.voice, b.style);
        const name = b.name?.trim() || `VO · ${b.text.slice(0, 40)}${b.text.length > 40 ? '…' : ''}`;
        const asset = await addAssetFile(s.file, 'voice', b.project ?? null, { name, tts: { voice: s.voice, style: b.style ?? '', model: s.model }, text: b.text });
        return { asset, duration: s.duration, file: path.basename(s.file) };
      }),
    };
  });
}
