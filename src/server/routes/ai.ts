import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { claudeJson, claudeStatus, recheckClaude } from '../ai/claude';
import { geminiJson, geminiModel } from '../ai/gemini';
import { canStoreSecrets, secretSource } from '../secrets';
import { fishCredit } from '../ai/fish';

const OK_SCHEMA = { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] };

/** AI connections: is Claude (via Claude Code) / Gemini set up, and a quick live test of each. */
export async function aiRoutes(app: FastifyInstance) {
  app.get('/api/ai', () => ({
    claude: claudeStatus(),
    gemini: { key: secretSource('GEMINI_API_KEY'), model: geminiModel() },
    fish: { key: secretSource('FISH_API_KEY') },
    canStore: canStoreSecrets(),
  }));
  app.post('/api/ai/test', async (req) => {
    const { provider } = z.object({ provider: z.enum(['claude', 'gemini', 'fish']) }).parse(req.body);
    const t0 = Date.now();
    try {
      if (provider === 'claude') {
        recheckClaude();
        const st = claudeStatus();
        if (!st.available) return { ok: false, error: st.detail };
        const r = await claudeJson<{ ok: boolean }>({ task: 'connection-test', tier: 'fast', timeoutMs: 120_000, system: 'Connection test.', prompt: 'Answer with ok: true.', schema: OK_SCHEMA });
        return { ok: !!r.ok, ms: Date.now() - t0, detail: st.via === 'cli' ? `Claude Code (${st.detail})` : 'Anthropic API key' };
      }
      if (provider === 'fish') {
        const c = await fishCredit();
        return { ok: true, ms: Date.now() - t0, detail: c.hasCredit ? `API credit ${c.credit}` : 'no API credit: voices use the free S3 Pro Free model' };
      }
      const r = await geminiJson<{ ok: boolean }>({ task: 'connection-test', prompt: 'Answer with {"ok": true}.', schema: OK_SCHEMA });
      return { ok: !!r.ok, ms: Date.now() - t0, detail: `model ${geminiModel()}` };
    } catch (e) {
      return { ok: false, ms: Date.now() - t0, error: (e as Error).message.slice(0, 400) };
    }
  });
}
