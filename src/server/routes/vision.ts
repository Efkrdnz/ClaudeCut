import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { startJob } from '../jobs';
import { driveOf, forgetPackInfo, freeSpace, installPack, packDir, packInfo, packParts } from '../vision/pack';
import { cleanStorage, dirSize, storageReport, type StorageId } from '../storage';

let sizeCache: { at: number; bytes: number } | null = null;
const packBytes = async (force: boolean) => {
  if (force || !sizeCache || Date.now() - sizeCache.at > 60_000) sizeCache = { at: Date.now(), bytes: await dirSize(packDir) };
  return sizeCache.bytes;
};
import { visionProvider } from '../vision';

export async function visionRoutes(app: FastifyInstance) {
  app.get<{ Querystring: { refresh?: string } }>('/api/vision', async (req) => ({
    gemini: !!visionProvider(),
    pack: await packInfo(req.query.refresh === '1'),
    bytes: await packBytes(req.query.refresh === '1'),
    parts: packParts(),
    dir: packDir,
    drive: driveOf(packDir),
    free: await freeSpace(packDir),
  }));
  // Remove the pack (frees the disk space; can be installed again)
  app.delete('/api/vision/pack', async () => {
    const freed = await cleanStorage('vision');
    forgetPackInfo();
    sizeCache = null;
    return { freed };
  });
  // What ARK keeps on disk, and cleaning up what can be re-made
  app.get('/api/storage', () => storageReport());
  app.post('/api/storage/clean', async (req) => {
    const { id } = z.object({ id: z.enum(['cache', 'vision', 'uv-cache']) }).parse(req.body);
    const freed = await cleanStorage(id as StorageId);
    if (id === 'vision') {
      forgetPackInfo();
      sizeCache = null;
    }
    return { freed };
  });
  app.post('/api/vision/install', (req) => {
    const { tier } = z.object({ tier: z.enum(['lite', 'full']) }).parse(req.body);
    sizeCache = null;
    return { job: startJob('vision-install', (ctx) => installPack(tier, ctx)) };
  });
}
