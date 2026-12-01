import fs from 'node:fs';
import { ffmpegPath } from './ffmpeg';
import { spawn } from 'node:child_process';

/** Waveform peaks: 100 values per second (0..1), cached next to the file. */
export async function peaks(file: string): Promise<{ rate: number; peaks: number[] }> {
  const cache = `${file}.peaks.json`;
  if (fs.existsSync(cache) && fs.statSync(cache).mtimeMs >= fs.statSync(file).mtimeMs) return JSON.parse(fs.readFileSync(cache, 'utf8'));
  const SR = 4000;
  const RATE = 100;
  const bin = SR / RATE;
  const out: number[] = [];
  await new Promise<void>((resolve, reject) => {
    const p = spawn(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-i', file, '-vn', '-ac', '1', '-ar', String(SR), '-f', 's16le', '-'], { windowsHide: true });
    let carry: Buffer = Buffer.alloc(0);
    let max = 0;
    let n = 0;
    p.stdout.on('data', (d: Buffer) => {
      const buf: Buffer = carry.length ? Buffer.concat([carry, d]) : d;
      const even = buf.length - (buf.length % 2);
      for (let i = 0; i < even; i += 2) {
        const v = Math.abs(buf.readInt16LE(i)) / 32768;
        if (v > max) max = v;
        if (++n === bin) {
          out.push(Math.round(max * 100) / 100);
          max = 0;
          n = 0;
        }
      }
      carry = buf.subarray(even);
    });
    p.on('error', reject);
    p.on('close', () => resolve());
  });
  const r = { rate: RATE, peaks: out };
  fs.writeFileSync(cache, JSON.stringify(r));
  return r;
}
