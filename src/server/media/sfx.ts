/**
 * Built-in sound effects, synthesised with ffmpeg on first run (no licensing questions):
 * whoosh (cut transitions), pop (text/graphic in), hit (emphasis), riser (into the payoff).
 */
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config';
import { db } from '../db';
import { ffmpeg } from './ffmpeg';

const RECIPES: Record<string, string[]> = {
  whoosh: ['-f', 'lavfi', '-i', 'anoisesrc=color=pink:duration=0.6:amplitude=0.9', '-af', 'highpass=f=300,lowpass=f=5000,afade=t=in:d=0.35:curve=exp,afade=t=out:st=0.35:d=0.25,volume=1.5'],
  pop: ['-f', 'lavfi', '-i', 'sine=f=880:duration=0.09', '-af', 'afade=t=out:st=0.0:d=0.09:curve=exp,volume=0.8'],
  hit: ['-f', 'lavfi', '-i', 'sine=f=55:duration=0.5', '-f', 'lavfi', '-i', 'anoisesrc=color=brown:duration=0.12:amplitude=0.7', '-filter_complex', '[0][1]amix=inputs=2:normalize=0,afade=t=out:st=0.05:d=0.45:curve=exp,volume=1.6'],
  bing: ['-f', 'lavfi', '-i', 'sine=f=1318.5:duration=0.6', '-f', 'lavfi', '-i', 'sine=f=2637:duration=0.6', '-filter_complex', '[0][1]amix=inputs=2:weights=1 0.35:normalize=0,afade=t=out:st=0.02:d=0.58:curve=exp,volume=0.9'],
  ding: ['-f', 'lavfi', '-i', 'sine=f=987.8:duration=0.9', '-f', 'lavfi', '-i', 'sine=f=1975.5:duration=0.9', '-filter_complex', '[0][1]amix=inputs=2:weights=1 0.25:normalize=0,afade=t=out:st=0.02:d=0.88:curve=exp,volume=0.9'],
  coin: ['-f', 'lavfi', '-i', 'sine=f=987.8:duration=0.08', '-f', 'lavfi', '-i', 'sine=f=1318.5:duration=0.35', '-filter_complex', '[0][1]concat=n=2:v=0:a=1,afade=t=out:st=0.12:d=0.31,volume=0.7'],
  boom: ['-f', 'lavfi', '-i', 'sine=f=45:duration=0.9', '-f', 'lavfi', '-i', 'anoisesrc=color=brown:duration=0.4:amplitude=0.9', '-filter_complex', '[0][1]amix=inputs=2:normalize=0,lowpass=f=400,afade=t=out:st=0.05:d=0.85:curve=exp,volume=2'],
  riser: ['-f', 'lavfi', '-i', 'anoisesrc=color=white:duration=1.2:amplitude=0.5', '-af', 'highpass=f=800,afade=t=in:d=1.15:curve=exp,afade=t=out:st=1.15:d=0.05'],
};

export const SFX_NAMES = Object.keys(RECIPES);

export async function ensureSfx() {
  const dir = path.join(config.mediaDir, 'sfx');
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, args] of Object.entries(RECIPES)) {
    const file = path.join(dir, `${name}.wav`);
    if (!fs.existsSync(file)) await ffmpeg([...args, '-ar', '48000', '-ac', '2', file], 30_000);
    const has = db.prepare("SELECT id FROM assets WHERE kind='sfx' AND path=?").get(file);
    if (!has)
      db.prepare("INSERT INTO assets (id,path,kind,meta_json) VALUES (?,?,'sfx',?)").run(
        `sfx_${name}`,
        file,
        JSON.stringify({ name, builtin: true, has_audio: true }),
      );
  }
}

export const sfxUrl = (name: string) => `/media/sfx/${name}.wav`;
