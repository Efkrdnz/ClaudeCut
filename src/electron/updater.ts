/**
 * In-app updates from GitHub Releases.
 * Installed app (NSIS): electron-updater downloads the new installer in the background (differential, using the
 * blockmap), then "Restart to update" swaps it in; your data in %APPDATA%\ark-video is untouched.
 * Portable exe: can't replace itself, so we only tell you a new version exists and open its release page.
 */
import { app, BrowserWindow, ipcMain, shell } from 'electron';
import { autoUpdater } from 'electron-updater';
import { newerThan, type UpdateState } from '../shared/update';

const OWNER = 'Efkrdnz';
const REPO = 'ClaudeCut';
const RELEASES = `https://github.com/${OWNER}/${REPO}/releases`;
const EVERY = 4 * 60 * 60 * 1000;

export function setupUpdater(log: (...a: unknown[]) => void, beforeInstall: () => Promise<void>) {
  const portable = !!process.env.PORTABLE_EXECUTABLE_FILE;
  let state: UpdateState = { status: app.isPackaged ? 'idle' : 'disabled', current: app.getVersion(), portable, url: RELEASES };
  const set = (p: Partial<UpdateState>) => {
    state = { ...state, ...p };
    for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send('update-status', state);
  };

  autoUpdater.logger = { info: (m: unknown) => log('[update]', m), warn: (m: unknown) => log('[update] warn', m), error: (m: unknown) => log('[update] error', m), debug: () => {} };
  autoUpdater.autoDownload = true; // download quietly; you choose when to restart
  autoUpdater.autoInstallOnAppQuit = true; // or it installs the next time you close the app
  autoUpdater.on('checking-for-update', () => set({ status: 'checking', error: undefined }));
  autoUpdater.on('update-not-available', () => set({ status: 'none', checkedAt: Date.now() }));
  autoUpdater.on('update-available', (i) =>
    set({ status: 'downloading', version: i.version, progress: 0, notes: typeof i.releaseNotes === 'string' ? i.releaseNotes : undefined, url: `${RELEASES}/tag/v${i.version}`, checkedAt: Date.now() }),
  );
  autoUpdater.on('download-progress', (p) => set({ status: 'downloading', progress: p.percent / 100 }));
  autoUpdater.on('update-downloaded', (i) => set({ status: 'ready', version: i.version, progress: 1 }));
  autoUpdater.on('error', (e) => set({ status: 'error', error: e.message.split('\n')[0].slice(0, 200), checkedAt: Date.now() }));

  /** Portable: ask GitHub for the latest release and compare versions. */
  const checkPortable = async () => {
    set({ status: 'checking', error: undefined });
    try {
      const r = await fetch(`https://api.github.com/repos/${OWNER}/${REPO}/releases/latest`, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'ark-video-updater' } });
      if (!r.ok) throw new Error(`GitHub said ${r.status}`);
      const rel = (await r.json()) as { tag_name: string; html_url: string; body?: string };
      const v = rel.tag_name.replace(/^v/, '');
      set(newerThan(v, state.current) ? { status: 'available', version: v, url: rel.html_url, notes: rel.body, checkedAt: Date.now() } : { status: 'none', checkedAt: Date.now() });
    } catch (e) {
      set({ status: 'error', error: (e as Error).message, checkedAt: Date.now() });
    }
  };

  const check = async () => {
    if (!app.isPackaged) return state;
    if (state.status === 'downloading' || state.status === 'ready') return state;
    if (portable) await checkPortable();
    else await autoUpdater.checkForUpdates().catch((e) => set({ status: 'error', error: (e as Error).message.split('\n')[0] }));
    return state;
  };

  ipcMain.handle('update-state', () => state);
  ipcMain.handle('update-check', () => check());
  ipcMain.handle('update-install', async () => {
    if (state.status === 'ready') {
      await beforeInstall().catch(() => {});
      setImmediate(() => autoUpdater.quitAndInstall(true, true)); // silent install into the same folder, then relaunch
    } else if (state.url) shell.openExternal(state.url);
  });

  if (app.isPackaged && process.env.ARK_NO_UPDATE_CHECK !== '1') {
    setTimeout(check, 8_000);
    setInterval(check, EVERY);
  }
}
