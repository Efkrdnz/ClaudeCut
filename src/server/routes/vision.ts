import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { startJob } from '../jobs';
import { installPack, packInfo } from '../vision/pack';
import { visionProvider } from '../vision';

export async function visionRoutes(app: FastifyInstance) {
  app.get<{ Querystring: { refresh?: string } }>('/api/vision', async (req) => ({ gemini: !!visionProvider(), pack: await packInfo(req.query.refresh === '1') }));
  app.post('/api/vision/install', (req) => {
    const { tier } = z.object({ tier: z.enum(['lite', 'full']) }).parse(req.body);
    return { job: startJob('vision-install', (ctx) => installPack(tier, ctx)) };
  });
}
