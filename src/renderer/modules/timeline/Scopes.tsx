/**
 * Colour scopes over the preview picture: waveform (luma), RGB parade, vectorscope, histogram.
 * Sampled from the preview canvas a few times a second while the panel is open.
 */
import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { getPreviewCanvas } from './Preview';
import { cx } from '../../ui';

export type ScopeMode = 'waveform' | 'parade' | 'vector' | 'histogram';
const SW = 256; // sample width
const SH = 144;
const OW = 256; // scope image size
const OH = 150;

let sampler: HTMLCanvasElement | null = null;
function sample(): ImageData | null {
  const src = getPreviewCanvas();
  if (!src || !src.width) return null;
  sampler ??= document.createElement('canvas');
  if (sampler.width !== SW) Object.assign(sampler, { width: SW, height: SH });
  const g = sampler.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(src, 0, 0, SW, SH);
  try {
    return g.getImageData(0, 0, SW, SH);
  } catch {
    return null;
  }
}

const luma = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/** Accumulated counts → glowing dots. */
function paint(out: ImageData, acc: Float32Array, w: number, h: number, colour: (i: number) => [number, number, number], gain = 1) {
  let max = 0;
  for (let i = 0; i < acc.length; i++) if (acc[i] > max) max = acc[i];
  const norm = Math.log(1 + Math.max(1, max * 0.35));
  for (let i = 0; i < w * h; i++) {
    if (!acc[i]) continue;
    const v = Math.min(1, (Math.log(1 + acc[i]) / norm) * gain);
    const [r, g, b] = colour(i);
    const j = i * 4;
    out.data[j] = Math.min(255, out.data[j] + r * v);
    out.data[j + 1] = Math.min(255, out.data[j + 1] + g * v);
    out.data[j + 2] = Math.min(255, out.data[j + 2] + b * v);
    out.data[j + 3] = 255;
  }
}

export function drawScope(mode: ScopeMode, img: ImageData, ctx: CanvasRenderingContext2D) {
  const W = mode === 'vector' ? OH : OW;
  const H = OH;
  const out = ctx.createImageData(W, H);
  for (let i = 3; i < out.data.length; i += 4) out.data[i] = 255;
  const d = img.data;
  if (mode === 'waveform' || mode === 'parade') {
    const accs = [new Float32Array(W * H), new Float32Array(W * H), new Float32Array(W * H)];
    const third = Math.floor(W / 3);
    for (let y = 0; y < img.height; y++)
      for (let x = 0; x < img.width; x++) {
        const k = (y * img.width + x) * 4;
        const r = d[k];
        const g = d[k + 1];
        const b = d[k + 2];
        if (mode === 'waveform') {
          const yy = Math.round((1 - luma(r, g, b) / 255) * (H - 1));
          const xx = Math.floor((x / img.width) * W);
          accs[0][yy * W + xx]++;
        } else {
          [r, g, b].forEach((v, c) => {
            const yy = Math.round((1 - v / 255) * (H - 1));
            const xx = c * third + Math.floor((x / img.width) * (third - 2));
            accs[c][yy * W + xx]++;
          });
        }
      }
    if (mode === 'waveform') paint(out, accs[0], W, H, () => [150, 255, 170]);
    else {
      paint(out, accs[0], W, H, () => [255, 70, 60]);
      paint(out, accs[1], W, H, () => [70, 255, 90]);
      paint(out, accs[2], W, H, () => [70, 120, 255]);
    }
  } else if (mode === 'vector') {
    const acc = new Float32Array(W * H);
    const hueAt = new Float32Array(W * H * 3);
    const R = H / 2 - 4;
    for (let k = 0; k < d.length; k += 4) {
      const r = d[k] / 255;
      const g = d[k + 1] / 255;
      const b = d[k + 2] / 255;
      const cb = -0.1146 * r - 0.3854 * g + 0.5 * b;
      const cr = 0.5 * r - 0.4542 * g - 0.0458 * b;
      const x = Math.round(W / 2 + cb * 2 * R);
      const y = Math.round(H / 2 - cr * 2 * R);
      if (x < 0 || y < 0 || x >= W || y >= H) continue;
      const i = y * W + x;
      acc[i]++;
      hueAt[i * 3] = d[k];
      hueAt[i * 3 + 1] = d[k + 1];
      hueAt[i * 3 + 2] = d[k + 2];
    }
    paint(out, acc, W, H, (i) => [80 + hueAt[i * 3] * 0.7, 80 + hueAt[i * 3 + 1] * 0.7, 80 + hueAt[i * 3 + 2] * 0.7]);
  } else {
    const hist = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];
    for (let k = 0; k < d.length; k += 4) {
      hist[0][d[k]]++;
      hist[1][d[k + 1]]++;
      hist[2][d[k + 2]]++;
      hist[3][Math.round(luma(d[k], d[k + 1], d[k + 2]))]++;
    }
    let max = 1;
    for (const h of hist.slice(0, 3)) for (let i = 2; i < 254; i++) max = Math.max(max, h[i]);
    const cols: [number, number, number][] = [
      [255, 60, 60],
      [60, 220, 90],
      [70, 120, 255],
    ];
    for (let x = 0; x < W; x++) {
      const bin = Math.floor((x / W) * 256);
      for (let c = 0; c < 3; c++) {
        const top = Math.round(H - Math.min(1, hist[c][bin] / max) * (H - 2));
        for (let y = top; y < H; y++) {
          const j = (y * W + x) * 4;
          out.data[j] = Math.min(255, out.data[j] + cols[c][0] * 0.55);
          out.data[j + 1] = Math.min(255, out.data[j + 1] + cols[c][1] * 0.55);
          out.data[j + 2] = Math.min(255, out.data[j + 2] + cols[c][2] * 0.55);
        }
      }
    }
  }
  ctx.putImageData(out, 0, 0);
  // graticule
  ctx.save();
  ctx.strokeStyle = 'rgba(255,255,255,0.18)';
  ctx.fillStyle = 'rgba(255,255,255,0.45)';
  ctx.font = '9px Inter, sans-serif';
  ctx.lineWidth = 1;
  if (mode === 'waveform' || mode === 'parade') {
    for (const v of [0, 25, 50, 75, 100]) {
      const y = Math.round((1 - v / 100) * (H - 1)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(W, y);
      ctx.stroke();
      ctx.fillText(String(v), 2, Math.max(9, y - 2));
    }
    if (mode === 'parade')
      for (const x of [Math.floor(W / 3), Math.floor((2 * W) / 3)]) {
        ctx.beginPath();
        ctx.moveTo(x + 0.5, 0);
        ctx.lineTo(x + 0.5, H);
        ctx.stroke();
      }
  } else if (mode === 'vector') {
    const R = H / 2 - 4;
    ctx.beginPath();
    ctx.arc(W / 2, H / 2, R, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(W / 2 - R, H / 2);
    ctx.lineTo(W / 2 + R, H / 2);
    ctx.moveTo(W / 2, H / 2 - R);
    ctx.lineTo(W / 2, H / 2 + R);
    ctx.stroke();
    // 75 % colour targets
    for (const [lbl, r, g, b] of [
      ['R', 0.75, 0, 0],
      ['Y', 0.75, 0.75, 0],
      ['G', 0, 0.75, 0],
      ['C', 0, 0.75, 0.75],
      ['B', 0, 0, 0.75],
      ['M', 0.75, 0, 0.75],
    ] as const) {
      const cb = -0.1146 * r - 0.3854 * g + 0.5 * b;
      const cr = 0.5 * r - 0.4542 * g - 0.0458 * b;
      const x = W / 2 + cb * 2 * R;
      const y = H / 2 - cr * 2 * R;
      ctx.strokeRect(x - 4, y - 4, 8, 8);
      ctx.fillText(lbl, x + 5, y - 4);
    }
    // skin-tone line
    const [sr, sg, sb] = [0.87, 0.67, 0.55];
    const scb = -0.1146 * sr - 0.3854 * sg + 0.5 * sb;
    const scr = 0.5 * sr - 0.4542 * sg - 0.0458 * sb;
    const a = Math.atan2(-scr, scb);
    ctx.strokeStyle = 'rgba(255,200,150,0.45)';
    ctx.beginPath();
    ctx.moveTo(W / 2, H / 2);
    ctx.lineTo(W / 2 + Math.cos(a) * R, H / 2 + Math.sin(a) * R);
    ctx.stroke();
  }
  ctx.restore();
}

const MODES: { id: ScopeMode; label: string }[] = [
  { id: 'waveform', label: 'Waveform' },
  { id: 'parade', label: 'Parade' },
  { id: 'vector', label: 'Vectorscope' },
  { id: 'histogram', label: 'Histogram' },
];

/** Floating scopes panel over the preview. */
export function ScopesPanel({ onClose }: { onClose(): void }) {
  const [mode, setMode] = useState<ScopeMode>(() => {
    try {
      return (localStorage.getItem('ark.scope') as ScopeMode) || 'waveform';
    } catch {
      return 'waveform';
    }
  });
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    try {
      localStorage.setItem('ark.scope', mode);
    } catch {
      /* ignore */
    }
    const tick = () => {
      const img = sample();
      const cv = ref.current;
      if (!img || !cv) return;
      const W = mode === 'vector' ? OH : OW;
      if (cv.width !== W || cv.height !== OH) Object.assign(cv, { width: W, height: OH });
      drawScope(mode, img, cv.getContext('2d')!);
    };
    tick();
    const t = setInterval(tick, 150);
    return () => clearInterval(t);
  }, [mode]);
  return (
    <div className="absolute left-2 top-2 z-30 w-[290px] rounded-[8px] border border-line bg-black/85 p-1.5 shadow-2xl backdrop-blur" data-testid="scopes">
      <div className="mb-1 flex items-center gap-0.5">
        {MODES.map((m) => (
          <button key={m.id} onClick={() => setMode(m.id)} className={cx('h-6 rounded-[5px] px-1.5 text-[11px]', mode === m.id ? 'bg-raised font-semibold text-gold' : 'text-ink-3 hover:text-ink')}>
            {m.label}
          </button>
        ))}
        <button onClick={onClose} className="ml-auto text-ink-3 hover:text-ink" title="Close scopes">
          <X size={13} />
        </button>
      </div>
      <canvas ref={ref} className={cx('mx-auto block rounded-[4px]', mode === 'vector' ? 'h-[150px] w-[150px]' : 'h-[150px] w-full')} />
    </div>
  );
}
