import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { startJob } from '../jobs';
import { ROTO_POINTS } from '../../shared/matte';
import { driveOf, forgetPackInfo, freeSpace, installPack, packDir, packInfo, packParts, packReady, packTrack } from '../vision/pack';
import { mediaPath } from '../media/paths';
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
  // Follow what's inside a matte shape through a stretch of a source (forward and backward from `at`)
  app.post('/api/matte/track', (req) => {
    const b = z
      .object({ src: z.string().startsWith('/media/'), from: z.number().min(0), to: z.number().positive(), at: z.number().min(0), box: z.object({ x: z.number(), y: z.number(), w: z.number().positive(), h: z.number().positive() }), roto: z.boolean().optional() })
      .parse(req.body);
    // rotoscoping: the box keeps its size (the cut-out can't reach outside it) and each frame's outline comes back as points
    const extra = b.roto ? { fixed: true, outline: ROTO_POINTS } : {};
    return {
      job: startJob('matte-track', async (ctx) => {
        if (!(await packReady())) throw new Error('Tracking needs the vision pack: Settings → AI vision → Install Lite (CPU, ~250 MB) is enough.');
        const file = mediaPath(b.src);
        const box = { x: Math.max(0, b.box.x), y: Math.max(0, b.box.y), w: Math.min(1, b.box.w), h: Math.min(1, b.box.h) };
        const out: { t: number; x: number; y: number; w: number; h: number; pts?: [number, number][] }[] = [];
        const add = (start: number, frames: { t: number; boxes: [number, number, number, number][]; poly?: [number, number][] }[]) => {
          for (const f of frames) if (f.boxes[0] && (!b.roto || f.poly)) out.push({ t: +(start + f.t).toFixed(3), x: f.boxes[0][0], y: f.boxes[0][1], w: f.boxes[0][2], h: f.boxes[0][3], pts: f.poly });
        };
        if (b.to - b.at > 0.05) {
          ctx.step(b.roto ? 'Cutting it out, forwards' : 'Following it forwards', 0.1);
          add(b.at, (await packTrack(file, b.at, b.to, { keys: [{ t: 0, boxes: [box] }], ...extra }, false, 15)).frames);
        }
        if (b.at - b.from > 0.05) {
          ctx.step(b.roto ? 'Cutting it out, backwards' : 'Following it backwards', 0.55);
          add(b.from, (await packTrack(file, b.from, b.at, { keys: [{ t: +(b.at - b.from).toFixed(3), boxes: [box] }], reverse: true, ...extra }, false, 15)).frames);
        }
        out.sort((p, q) => p.t - q.t);
        return { samples: out.filter((p, i) => i === 0 || p.t - out[i - 1].t > 1e-3) };
      }),
    };
  });
  app.post('/api/vision/install', (req) => {
    const { tier } = z.object({ tier: z.enum(['lite', 'full']) }).parse(req.body);
    sizeCache = null;
    return { job: startJob('vision-install', (ctx) => installPack(tier, ctx)) };
  });
}
