import { contextBridge, ipcRenderer, webUtils } from 'electron';

const token = process.argv.find((a) => a.startsWith('--ark-token='))?.split('=')[1] ?? '';

contextBridge.exposeInMainWorld('ark', {
  token,
  platform: process.platform,
  /** Absolute path of a dropped/picked file (Electron only). */
  pathForFile: (f: File) => webUtils.getPathForFile(f),
  /** Reveal an exported file in Explorer. */
  showItemInFolder: (p: string) => ipcRenderer.invoke('show-item', p),
});
