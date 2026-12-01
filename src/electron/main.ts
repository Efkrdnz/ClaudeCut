/**
 * Electron main: starts the Fastify backend in-process on a random localhost port with a
 * per-launch token, then opens the UI from that same origin.
 */
import { app, BrowserWindow, ipcMain, session, shell } from 'electron';
import path from 'node:path';
import crypto from 'node:crypto';
import dotenv from 'dotenv';

const token = crypto.randomBytes(24).toString('hex');

async function boot() {
  const userData = app.getPath('userData');
  // .env next to the app data, then the working directory (dev).
  dotenv.config({ path: path.join(userData, '.env') });
  dotenv.config();
  process.env.ARK_DATA_DIR ||= userData;
  process.env.ARK_RESOURCES_DIR ||= app.isPackaged ? process.resourcesPath : app.getAppPath();
  process.env.ARK_TOKEN = token;

  // Import after env is set: config reads it at load time.
  const { buildServer } = await import('../server/app');
  const rendererDir = path.join(app.getAppPath(), 'dist', 'renderer');
  const server = await buildServer({ rendererDir });
  await server.listen({ port: Number(process.env.ARK_ELECTRON_PORT ?? 0), host: '127.0.0.1' });
  const addr = server.server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;

  // Only files inside the app's media folder can be revealed.
  ipcMain.handle('show-item', (_e, p: string) => {
    const media = path.resolve(path.join(process.env.ARK_DATA_DIR!, 'media'));
    const abs = path.resolve(String(p));
    if (abs.startsWith(media + path.sep)) shell.showItemInFolder(abs);
  });

  const win = new BrowserWindow({
    width: 1680,
    height: 1000,
    minWidth: 1200,
    minHeight: 720,
    backgroundColor: '#1b1f24',
    title: 'ARK VIDEO',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: false,
      additionalArguments: [`--ark-token=${token}`],
    },
  });

  const origin = `http://127.0.0.1:${port}`;
  const devUrlOrigin = process.env.VITE_DEV_SERVER_URL ? new URL(process.env.VITE_DEV_SERVER_URL).origin : null;
  const isOwn = (url: string) => {
    try {
      const o = new URL(url).origin;
      return o === origin || o === devUrlOrigin;
    } catch {
      return false;
    }
  };

  // Camera + mic for our own pages only (Studio, prompter). Windows may also need
  // Settings → Privacy → Camera/Microphone → "Let desktop apps access…".
  session.defaultSession.setPermissionRequestHandler((wc, permission, cb) => {
    cb(['media', 'fullscreen', 'clipboard-sanitized-write'].includes(permission) && isOwn(wc.getURL()));
  });
  session.defaultSession.setPermissionCheckHandler((wc, permission) => ['media', 'fullscreen'].includes(permission) && !!wc && isOwn(wc.getURL()));

  // Our own pages (the prompter) open as real windows, e.g. on the prompter monitor;
  // external links (Open Original, OAuth pages) go to the system browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isOwn(url))
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 1280,
          height: 800,
          backgroundColor: '#000000',
          autoHideMenuBar: true,
          title: 'ARK VIDEO · Prompter',
          webPreferences: {
            preload: path.join(__dirname, 'preload.cjs'),
            contextIsolation: true,
            sandbox: false,
            additionalArguments: [`--ark-token=${token}`],
          },
        },
      };
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  await win.loadURL(devUrl ?? `${origin}/index.html`);

  app.on('before-quit', () => server.close());
}

app.whenReady().then(boot).catch((e) => {
  console.error(e);
  app.quit();
});
app.on('window-all-closed', () => app.quit());
