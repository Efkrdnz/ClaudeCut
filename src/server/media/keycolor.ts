/** Guess a green / blue screen's colour: the saturated green or blue that fills the edges of the frame. */
import { spawn } from 'node:child_process';
import { ffmpegPath } from './ffmpeg';

const W = 96;
const H = 54;
export function detectKeyColor(file: string, t: number): Promise<string | null> {
  return new Promise((resolve) => {
    const p = spawn(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-ss', Math.max(0, t).toFixed(3), '-i', file, '-frames:v', '1', '-vf', `scale=${W}:${H}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { windowsHide: true });
    const chunks: Buffer[] = [];
    p.stdout.on('data', (d: Buffer) => chunks.push(d));
    p.on('error', () => resolve(null));
    p.on('close', () => {
      const d = Buffer.concat(chunks);
      if (d.length < W * H * 3) return resolve(null);
      const pick: { g: number[][]; b: number[][] } = { g: [], b: [] };
      const m = 0.15;
      for (let y = 0; y < H; y++)
        for (let x = 0; x < W; x++) {
          if (x > W * m && x < W * (1 - m) && y > H * m && y < H * (1 - m)) continue; // edges only
          const j = (y * W + x) * 3;
          const [r, g, b] = [d[j], d[j + 1], d[j + 2]];
          if (Math.max(r, g, b) - Math.min(r, g, b) < 50) continue; // not saturated
          if (g > r && g > b) pick.g.push([r, g, b]);
          else if (b > r && b > g) pick.b.push([r, g, b]);
        }
      const best = pick.g.length >= pick.b.length ? pick.g : pick.b;
      if (best.length < 40) return resolve(null);
      const med = [0, 1, 2].map((i) => best.map((c) => c[i]).sort((a, b) => a - b)[Math.floor(best.length / 2)]);
      resolve('#' + med.map((v) => v.toString(16).padStart(2, '0')).join(''));
    });
  });
}
