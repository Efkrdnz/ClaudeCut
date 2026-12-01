// Dev entry: run the backend on its own (the renderer runs under `vite`).
import path from 'node:path';
import { buildServer } from './app';
import { config } from './config';

const app = await buildServer({ rendererDir: path.join(config.resourcesDir, 'dist', 'renderer') });
await app.listen({ port: config.port, host: '127.0.0.1' });
console.log(`ARK VIDEO server on http://127.0.0.1:${config.port}  (data: ${config.dataDir})`);
