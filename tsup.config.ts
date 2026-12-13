import { defineConfig } from 'tsup';

// Bundles the Electron main + preload. The Fastify server is bundled into main.
export default defineConfig({
  entry: { main: 'src/electron/main.ts', preload: 'src/electron/preload.ts' },
  outDir: 'dist-electron',
  format: ['cjs'],
  outExtension: () => ({ js: '.cjs' }),
  platform: 'node',
  target: 'node22',
  external: ['electron', 'electron-updater', 'ffmpeg-static', 'ffprobe-static', '@napi-rs/canvas'],
  shims: true,
  removeNodeProtocol: false, // node:sqlite only exists with the prefix
  clean: true,
});
