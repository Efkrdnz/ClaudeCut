/**
 * The ARK backend (Fastify, SQLite, ffmpeg, analysis, graphics rendering) in its own process, started by
 * the Electron main process with utilityProcess.fork. Keeping it out of the main process means heavy work
 * here (rendering graphics frames, audio analysis, unpacking a mod) never freezes the window: Electron's
 * main process is also the one that handles the window, input and resizing.
 *
 * Talks to main over parentPort: sends { type: 'ready', port } once listening; 'close' asks it to stop.
 * If the separate process can't start, main loads this file itself and calls startBackend() (the old way).
 */
const PREFERRED_PORT = 47815; // a fixed port keeps the page's saved settings (localStorage is per port)

/** Start the backend; resolves with its port and a way to stop it. */
export async function startBackend(): Promise<{ port: number; close(): Promise<void> }> {
  const { buildServer } = await import('../server/app');
  const server = await buildServer({ rendererDir: process.env.ARK_RENDERER_DIR! });
  const want = Number(process.env.ARK_ELECTRON_PORT ?? PREFERRED_PORT);
  try {
    await server.listen({ port: want, host: '127.0.0.1' });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EADDRINUSE' || process.env.ARK_ELECTRON_PORT) throw e;
    await server.listen({ port: 0, host: '127.0.0.1' }); // another copy (or another app) has it
  }
  const addr = server.server.address();
  return { port: typeof addr === 'object' && addr ? addr.port : 0, close: () => server.close() };
}

// Started by the main process as a utility process: report the port, stop when asked.
const parent = (process as unknown as { parentPort?: { postMessage(m: unknown): void; on(e: 'message', f: (m: { data: unknown }) => void): void } }).parentPort;
if (parent) {
  process.on('uncaughtException', (e) => console.error('[server] uncaught', e));
  process.on('unhandledRejection', (e) => console.error('[server] unhandled rejection', e));
  startBackend()
    .then(({ port, close }) => {
      parent.on('message', async (m) => {
        if ((m.data as { type?: string })?.type === 'close') {
          await close().catch(() => {});
          process.exit(0);
        }
      });
      parent.postMessage({ type: 'ready', port });
    })
    .catch((e) => {
      console.error('[server] failed to start', e);
      process.exit(1);
    });
}
