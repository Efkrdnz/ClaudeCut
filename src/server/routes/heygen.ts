import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db, getSetting, setSetting } from '../db';
import { canStoreSecrets, deleteSecret, SECRET_NAMES, secretSource, setSecret, type SecretName } from '../secrets';
import { heygenConfigured, listAvatars, listVoices, remainingQuota } from '../integrations/heygen';
import { resumeHeygenPolling, startHeygenTake } from '../integrations/heygenTakes';

export async function heygenRoutes(app: FastifyInstance) {
  resumeHeygenPolling();

  // Keys (values are never returned)
  app.get('/api/secrets', () => ({ canStore: canStoreSecrets(), keys: Object.fromEntries(SECRET_NAMES.map((n) => [n, secretSource(n)])) }));
  app.put<{ Params: { name: string } }>('/api/secrets/:name', (req, reply) => {
    if (!SECRET_NAMES.includes(req.params.name as SecretName)) return reply.code(400).send({ error: 'Unknown key' });
    const { value } = z.object({ value: z.string().min(8).max(500) }).parse(req.body);
    setSecret(req.params.name as SecretName, value);
    return { ok: true, source: secretSource(req.params.name as SecretName) };
  });
  app.delete<{ Params: { name: string } }>('/api/secrets/:name', (req) => {
    if (SECRET_NAMES.includes(req.params.name as SecretName)) deleteSecret(req.params.name as SecretName);
    return { ok: true };
  });

  app.get('/api/heygen/status', async () => {
    const source = secretSource('HEYGEN_API_KEY');
    if (!heygenConfigured()) return { connected: false, source, canStore: canStoreSecrets(), quota: null, error: null };
    try {
      return { connected: true, source, canStore: canStoreSecrets(), quota: await remainingQuota(), error: null };
    } catch (e) {
      return { connected: false, source, canStore: canStoreSecrets(), quota: null, error: (e as Error).message };
    }
  });
  app.get<{ Querystring: { refresh?: string } }>('/api/heygen/avatars', (req) => listAvatars(req.query.refresh === '1'));
  app.get<{ Querystring: { refresh?: string } }>('/api/heygen/voices', (req) => listVoices(req.query.refresh === '1'));

  // Default avatar + voice per brand ("_" = no brand)
  app.get('/api/heygen/defaults', () => JSON.parse(getSetting('heygen_defaults', '{}')));
  app.put('/api/heygen/defaults', (req) => {
    const b = z.object({ brand: z.string(), avatar_id: z.string(), voice_id: z.string(), speed: z.number().min(0.5).max(1.5).default(1), background: z.string().default('#1b1f24') }).parse(req.body);
    const all = JSON.parse(getSetting('heygen_defaults', '{}'));
    all[b.brand] = { avatar_id: b.avatar_id, voice_id: b.voice_id, speed: b.speed, background: b.background };
    setSetting('heygen_defaults', JSON.stringify(all));
    return all;
  });

  // Generate (spends HeyGen credits: the UI always confirms first)
  app.post('/api/heygen/generate', async (req) => {
    const b = z
      .object({
        session_id: z.string(),
        avatar_id: z.string(),
        voice_id: z.string(),
        speed: z.number().min(0.5).max(1.5).default(1),
        background: z.string().regex(/^#[0-9a-f]{6}$/i).default('#1b1f24'),
        confirm: z.literal(true),
      })
      .parse(req.body);
    return startHeygenTake({ sessionId: b.session_id, avatarId: b.avatar_id, voiceId: b.voice_id, speed: b.speed, background: b.background });
  });

  app.patch<{ Params: { id: string } }>('/api/sessions/:id', (req) => {
    const b = z.object({ mode: z.enum(['film', 'heygen']) }).parse(req.body);
    db.prepare('UPDATE sessions SET mode=? WHERE id=?').run(b.mode, req.params.id);
    return { ok: true };
  });
}
