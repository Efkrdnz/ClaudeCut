/**
 * Electron main: starts the Fastify backend in-process on a random localhost port with a
 * per-launch token, then opens the UI from that same origin.
 */
import { app, BrowserWindow, ipcMain, session, shell } from 'electron';
import { setupUpdater } from './updater';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import dotenv from 'dotenv';

const token = crypto.randomBytes(24).toString('hex');

// Antivirus / endpoint tools on Windows often kill Chromium's sandboxed network process at
// startup ("Network service crashed"). Running it unsandboxed avoids that; ARK only talks to
// its own local server and to the APIs you connect.
app.commandLine.appendSwitch('disable-features', 'NetworkServiceSandbox');

// One data folder for dev and installed builds: %APPDATA%\ark-video (.env, projects, media, log).
app.setPath('userData', path.join(app.getPath('appData'), 'ark-video'));

// Log to %APPDATA%\ark-video\ark.log (send this file when something breaks).
let logFile = '';
function log(...a: unknown[]) {
  const line = `[${new Date().toISOString()}] ${a.map((x) => (x instanceof Error ? `${x.message}\n${x.stack}` : typeof x === 'string' ? x : JSON.stringify(x))).join(' ')}\n`;
  process.stdout.write(line);
  if (logFile) fs.appendFileSync(logFile, line);
}
process.on('uncaughtException', (e) => log('uncaught', e));
process.on('unhandledRejection', (e) => log('unhandled rejection', e as Error));

/** loadURL can fail while Chromium restarts its network service; retry before giving up. */
async function loadWithRetry(win: BrowserWindow, url: string) {
  for (let i = 1; i <= 6; i++) {
    try {
      await win.loadURL(url);
      return;
    } catch (e) {
      log(`load attempt ${i} failed:`, e as Error);
      await new Promise((r) => setTimeout(r, 700 * i));
    }
  }
  const html = `<body style="background:#1b1f24;color:#f2f4f7;font:14px system-ui;padding:40px">
    <h2 style="color:#f5a623">ARK VIDEO couldn’t open its window</h2>
    <p>The app’s local server is running at <code>${url}</code>, but Chromium couldn’t load it (often security software blocking local connections).</p>
    <p>Try: allow ARK VIDEO in your antivirus / firewall, then restart. Details are in <code>${logFile}</code>.</p></body>`;
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
}

async function boot() {
  const userData = app.getPath('userData');
  fs.mkdirSync(userData, { recursive: true });
  logFile = path.join(userData, 'ark.log');
  log(`ARK VIDEO ${app.getVersion()} starting (electron ${process.versions.electron}, node ${process.versions.node}, packaged ${app.isPackaged})`);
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

  ipcMain.handle('open-folder', async (_e, p: string) => {
    const abs = path.resolve(String(p));
    const data = path.resolve(process.env.ARK_DATA_DIR!);
    const uvCache = path.resolve(process.env.LOCALAPPDATA ?? '', 'uv', 'cache');
    if ((abs === data || abs.startsWith(data + path.sep) || abs === uvCache) && fs.existsSync(abs)) await shell.openPath(abs);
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
  log(`server on ${origin}`);
  win.webContents.on('render-process-gone', (_e, d) => log('renderer gone', d));
  win.webContents.on('did-fail-load', (_e, code, desc, url) => log('did-fail-load', { code, desc, url }));
  setupUpdater(log, async () => {
    await server.close();
  });
  await loadWithRetry(win, devUrl ?? `${origin}/index.html`);

  app.on('before-quit', () => server.close());
}

app.on('child-process-gone', (_e, d) => log('child process gone', d));
app.whenReady().then(boot).catch((e) => {
  log('startup failed', e);
  app.quit();
});
app.on('window-all-closed', () => app.quit());
