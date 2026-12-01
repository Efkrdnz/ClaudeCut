import { contextBridge, ipcRenderer, webUtils } from 'electron';

const token = process.argv.find((a) => a.startsWith('--ark-token='))?.split('=')[1] ?? '';

contextBridge.exposeInMainWorld('ark', {
  token,
  platform: process.platform,
  /** Absolute path of a dropped/picked file (Electron only). */
  pathForFile: (f: File) => webUtils.getPathForFile(f),
  /** Reveal an exported file in Explorer. */
  showItemInFolder: (p: string) => ipcRenderer.invoke('show-item', p),
  /** Open one of ARK's own folders (data folder, or uv's cache) in Explorer. */
  openFolder: (p: string) => ipcRenderer.invoke('open-folder', p),
  /** In-app updates from GitHub Releases. */
  updates: {
    state: () => ipcRenderer.invoke('update-state'),
    check: () => ipcRenderer.invoke('update-check'),
    install: () => ipcRenderer.invoke('update-install'),
    onStatus: (fn: (s: unknown) => void) => {
      const h = (_e: unknown, s: unknown) => fn(s);
      ipcRenderer.on('update-status', h);
      return () => ipcRenderer.removeListener('update-status', h);
    },
  },
});
