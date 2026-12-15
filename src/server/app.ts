import Fastify from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import fs from 'node:fs';
import path from 'node:path';
import { ZodError } from 'zod';
import { config } from './config';
import { coreRoutes } from './routes/core';
import { brandRoutes } from './routes/brands';
import { swipeRoutes } from './routes/swipes';
import { scriptRoutes } from './routes/scripts';
import { studioRoutes } from './routes/studio';
import { commandRoutes, timelineRoutes } from './routes/timelines';
import { assetRoutes } from './routes/assets';
import { heygenRoutes } from './routes/heygen';
import { deliverRoutes } from './routes/deliver';
import { visionRoutes } from './routes/vision';
import { aiRoutes } from './routes/ai';
import { planRoutes } from './routes/plans';
import { presetRoutes } from './routes/presets';
import { ensureSfx } from './media/sfx';
import { ensureFfmpeg } from './media/ffmpeg';

export async function buildServer(opts: { rendererDir?: string } = {}) {
  const app = Fastify({ logger: { level: 'warn' }, bodyLimit: 10 * 1024 * 1024 });

  // Local only. The dev server (vite) proxies; Electron loads from this origin.
  await app.register(cors, { origin: [/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/] });
  await app.register(multipart, { limits: { fileSize: 2 * 1024 * 1024 * 1024 } });
  await app.register(fastifyStatic, { root: config.mediaDir, prefix: '/media/', decorateReply: false });

  // Per-launch token (set by Electron). Stops other local pages/apps from driving the API.
  const token = process.env.ARK_TOKEN;
  if (token) {
    app.addHook('onRequest', async (req, reply) => {
      if (!req.url.startsWith('/api/')) return; // static UI + media are read-only
      if (req.method === 'GET' && req.url.startsWith('/api/media/')) return; // frames/peaks for <img>, same data as /media
      if (req.headers['x-ark-token'] !== token) return reply.code(401).send({ error: 'Unauthorized' });
    });
  }

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof ZodError) return reply.code(400).send({ error: 'Invalid input', issues: err.issues });
    const e = err as Error & { statusCode?: number };
    reply.code(e.statusCode && e.statusCode >= 400 ? e.statusCode : 500).send({ error: e.message });
  });

  await app.register(coreRoutes);
  await app.register(brandRoutes);
  await app.register(swipeRoutes);
  await app.register(scriptRoutes);
  await app.register(studioRoutes);
  await app.register(timelineRoutes);
  await app.register(commandRoutes);
  await app.register(assetRoutes);
  await app.register(heygenRoutes);
  await app.register(deliverRoutes);
  await app.register(visionRoutes);
  await app.register(aiRoutes);
  await app.register(presetRoutes);
  await app.register(planRoutes);
  // ffmpeg first (downloads once if npm skipped it), then the built-in sound effects.
  ensureFfmpeg()
    .then(() => ensureSfx())
    .catch((e) => app.log.warn(`Media tools not ready: ${e.message}`));

  // Caption fonts, so the preview canvas draws with the same font the export burns in.
  const fonts = [path.join(config.resourcesDir, 'resources', 'fonts'), path.join(config.resourcesDir, 'fonts')].find((d) => fs.existsSync(d));
  if (fonts) await app.register(fastifyStatic, { root: fonts, prefix: '/fonts/', decorateReply: false, maxAge: '30d' }); // bundled fonts never change

  if (opts.rendererDir && fs.existsSync(opts.rendererDir)) {
    await app.register(fastifyStatic, {
      root: opts.rendererDir,
      prefix: '/',
      decorateReply: false,
      cacheControl: false, // set below instead
      // Vite's assets/ files have a content hash in their name: cache them for good (no revalidation, and
      // Chromium keeps their compiled code); index.html is checked each time so an update shows at once.
      setHeaders: (res, file) => res.header('cache-control', /[\\/]assets[\\/]/.test(file) ? 'public, max-age=31536000, immutable' : 'no-cache'),
    });
  }
  return app;
}
