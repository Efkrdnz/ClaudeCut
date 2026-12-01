import { contextBridge, webUtils } from 'electron';

const token = process.argv.find((a) => a.startsWith('--ark-token='))?.split('=')[1] ?? '';

contextBridge.exposeInMainWorld('ark', {
  token,
  platform: process.platform,
  /** Absolute path of a dropped/picked file (Electron only). */
  pathForFile: (f: File) => webUtils.getPathForFile(f),
});
