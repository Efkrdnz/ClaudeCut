import 'dotenv/config';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

function defaultDataDir() {
  if (process.env.ARK_DATA_DIR) return process.env.ARK_DATA_DIR;
  if (process.platform === 'win32' && process.env.APPDATA) return path.join(process.env.APPDATA, 'ark-video');
  return path.join(os.homedir(), '.ark-video');
}

/** Folder that holds prompts/ and schemas/. Electron sets ARK_RESOURCES_DIR when packaged. */
function resourcesDir() {
  if (process.env.ARK_RESOURCES_DIR) return process.env.ARK_RESOURCES_DIR;
  // dev: repo root (src/server/config.ts → ../../)
  try {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const root = path.resolve(here, '..', '..');
    if (fs.existsSync(path.join(root, 'prompts'))) return root;
  } catch {
    /* bundled as CJS */
  }
  return process.cwd();
}

const dataDir = defaultDataDir();

export const config = {
  port: Number(process.env.ARK_PORT ?? 5178),
  dataDir,
  mediaDir: path.join(dataDir, 'media'),
  binDir: path.join(dataDir, 'bin'),
  dbPath: path.join(dataDir, 'ark.db'),
  resourcesDir: resourcesDir(),
  gemini: {
    key: process.env.GEMINI_API_KEY || '',
    model: process.env.GEMINI_MODEL || 'gemini-flash-latest',
  },
  claude: {
    cliPath: process.env.CLAUDE_CLI_PATH || 'claude',
    apiKey: process.env.ANTHROPIC_API_KEY || '',
    fast: process.env.CLAUDE_MODEL_FAST || 'sonnet',
    smart: process.env.CLAUDE_MODEL_SMART || 'opus',
  },
  whisper: {
    bin: process.env.WHISPER_CPP_PATH || '',
    model: process.env.WHISPER_MODEL_PATH || '',
  },
  ffmpegPath: process.env.FFMPEG_PATH || '',
  ffprobePath: process.env.FFPROBE_PATH || '',
  ytdlpPath: process.env.YTDLP_PATH || '',
};

for (const d of [config.dataDir, config.mediaDir, config.binDir]) fs.mkdirSync(d, { recursive: true });

export function readResource(rel: string): string {
  return fs.readFileSync(path.join(config.resourcesDir, rel), 'utf8');
}
