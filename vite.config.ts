import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath } from 'node:url';

const port = Number(process.env.ARK_PORT ?? 5178);

export default defineConfig({
  root: 'src/renderer',
  base: './',
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@shared': fileURLToPath(new URL('./src/shared', import.meta.url)) } },
  server: {
    port: 5173,
    proxy: {
      '/api': `http://127.0.0.1:${port}`,
      '/media': `http://127.0.0.1:${port}`,
      '/fonts': `http://127.0.0.1:${port}`,
    },
  },
  build: { outDir: '../../dist/renderer', emptyOutDir: true, chunkSizeWarningLimit: 2000 },
});
