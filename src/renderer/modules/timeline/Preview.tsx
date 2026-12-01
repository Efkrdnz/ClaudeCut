/**
 * Preview compositor: draws the timeline at the playhead onto a 9:16 canvas, the same way the
 * export renders it (cover-crop + punch-in, looks, b-roll over camera, PiP, titles, graphics,
 * captions with the active word highlighted). Media elements are pooled by source and kept in
 * sync with the playhead; audio plays from the A lanes.
 */
import { useEffect, useRef } from 'react';
import { clipEnd, edlDuration, type Clip, type Edl } from '@shared/edl';
import { captionStyle, clipWords, GRAPHIC, TITLE } from '@shared/captions';
import { LOOKS, type LookPreset } from '@shared/audio';
import { setPlayhead, setPlaying, useEdl } from '../../lib/edlStore';

const CW = 540;
const CH = 960;
const S = CW / 1080; // canvas px per export px
const IMAGE = /\.(png|jpe?g|webp)(\?|$)/i;

const videos = new Map<string, HTMLVideoElement>();
const audios = new Map<string, HTMLAudioElement>();
const images = new Map<string, HTMLImageElement>();

function videoFor(src: string) {
  let v = videos.get(src);
  if (!v) {
    v = document.createElement('video');
    v.src = src;
    v.muted = true;
    v.preload = 'auto';
    v.playsInline = true;
    videos.set(src, v);
  }
  return v;
}
function audioFor(key: string, src: string) {
  let a = audios.get(key);
  if (!a) {
    a = document.createElement('audio');
    a.src = src;
    a.preload = 'auto';
    audios.set(key, a);
  }
  return a;
}
function imageFor(src: string) {
  let i = images.get(src);
  if (!i) {
    i = new Image();
    i.src = src;
    images.set(src, i);
  }
  return i;
}

/** Keep a media element at the right source time for a clip. */
function sync(el: HTMLMediaElement, c: Clip, t: number, playing: boolean) {
  const want = (c.in ?? 0) + (t - c.start);
  const tol = playing ? 0.25 : 0.04;
  if (Math.abs(el.currentTime - want) > tol && el.readyState >= 1) el.currentTime = Math.max(0, want);
  if (playing && el.paused) el.play().catch(() => {});
  if (!playing && !el.paused) el.pause();
}

function drawCover(g: CanvasRenderingContext2D, src: CanvasImageSource, sw: number, sh: number, punch = 1, box = { x: 0, y: 0, w: CW, h: CH }) {
  if (!sw || !sh) return;
  const scale = Math.max(box.w / sw, box.h / sh) * punch;
  const w = sw * scale;
  const h = sh * scale;
  g.drawImage(src, box.x + (box.w - w) / 2, box.y + (box.h - h) / 2, w, h);
}

function filterFor(c: Clip) {
  const parts: string[] = [];
  if (c.correction && c.correction.exposure !== 1) parts.push(`brightness(${c.correction.exposure.toFixed(3)})`);
  const look = c.look ? LOOKS[c.look as LookPreset]?.css : '';
  if (look) parts.push(look);
  return parts.join(' ') || 'none';
}

function roundRect(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  g.beginPath();
  g.roundRect(x, y, w, h, r);
}

function wrap(g: CanvasRenderingContext2D, text: string, maxW: number): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (g.measureText(next).width > maxW && cur) {
      lines.push(cur);
      cur = w;
    } else cur = next;
  }
  if (cur) lines.push(cur);
  return lines;
}

function boxedText(g: CanvasRenderingContext2D, text: string, y: number, font: string, size: number, fg: string, bg: string, pad: number) {
  g.font = `${size * S}px "${font}", Inter, sans-serif`;
  g.textAlign = 'center';
  g.textBaseline = 'top';
  const lines = wrap(g, text, CW - 160 * S);
  const lh = size * S * 1.2;
  lines.forEach((l, i) => {
    const w = g.measureText(l).width;
    g.fillStyle = bg;
    roundRect(g, CW / 2 - w / 2 - pad * S, y + i * lh - pad * S * 0.5, w + pad * 2 * S, lh + pad * S, 6);
    g.fill();
    g.fillStyle = fg;
    g.fillText(l, CW / 2, y + i * lh);
  });
}

export function render(g: CanvasRenderingContext2D, e: Edl, t: number, playing: boolean) {
  const hidden = new Set(e.lanes.filter((l) => l.hidden).map((l) => l.id));
  const mutedLanes = new Set(e.lanes.filter((l) => l.muted).map((l) => l.id));
  g.fillStyle = '#000';
  g.fillRect(0, 0, CW, CH);

  const at = (lane: Clip['lane']) => (hidden.has(lane) ? [] : e.clips.filter((c) => c.lane === lane && t >= c.start && t < clipEnd(c)));
  const v1 = at('V1').filter((c) => c.src);
  const v2 = at('V2');
  const usedVideos = new Set<string>();

  const drawMedia = (c: Clip, box?: { x: number; y: number; w: number; h: number }) => {
    if (!c.src) return;
    g.save();
    g.filter = filterFor(c);
    if (IMAGE.test(c.src)) {
      const im = imageFor(c.src);
      if (im.complete) drawCover(g, im, im.naturalWidth, im.naturalHeight, c.punchIn ?? 1, box);
    } else {
      const v = videoFor(c.src);
      usedVideos.add(c.src);
      sync(v, c, t, playing);
      if (v.readyState >= 2) drawCover(g, v, v.videoWidth, v.videoHeight, c.punchIn ?? 1, box);
    }
    g.restore();
  };

  for (const c of v1) drawMedia(c);
  for (const c of v2) {
    if (c.src) drawMedia(c);
    else if (c.placeholder) {
      g.fillStyle = 'rgba(15,18,22,0.72)';
      g.fillRect(0, 0, CW, CH);
      boxedText(g, `[ ${c.placeholder} ]`, CH * 0.44, 'Inter ExtraBold', 44, '#ffffff', '#1b1f24', 26);
    }
  }
  // PiP face cam over b-roll
  if (e.mode === 'pip' && v2.some((c) => c.src)) {
    const w = CW * e.pip.size;
    const h = (w * 16) / 9;
    const m = 48 * S;
    const x = e.pip.corner.endsWith('l') ? m : CW - w - m;
    const y = e.pip.corner.startsWith('t') ? m + 120 * S : CH - h - m - 260 * S;
    for (const c of v1) {
      g.save();
      roundRect(g, x, y, w, h, 14);
      g.clip();
      drawMedia(c, { x, y, w, h });
      g.restore();
      g.strokeStyle = 'rgba(255,255,255,0.85)';
      g.lineWidth = 2;
      roundRect(g, x, y, w, h, 14);
      g.stroke();
    }
  }
  for (const [src, v] of videos) if (!usedVideos.has(src) && !v.paused) v.pause();

  // Titles / graphics / captions
  for (const c of at('T2')) if (c.text) boxedText(g, c.text, CH * TITLE.y, TITLE.font, TITLE.size, TITLE.color, TITLE.box, 18);
  for (const c of at('G1')) if (c.text) boxedText(g, c.text, CH * GRAPHIC.y, GRAPHIC.font, GRAPHIC.size, GRAPHIC.color, GRAPHIC.box, 14);
  const st = captionStyle(e.captionStyle);
  for (const c of at('T1')) {
    const words = clipWords(c);
    const items = words.length ? words : [{ w: c.text ?? '', start: c.start, end: clipEnd(c) }];
    const active = items.findIndex((w, i) => t >= w.start && (t < (items[i + 1]?.start ?? Infinity)));
    g.font = `${st.size * S}px "${st.font}", Inter, sans-serif`;
    g.textBaseline = 'alphabetic';
    g.textAlign = 'left';
    g.lineJoin = 'round';
    const txt = items.map((w) => (st.uppercase ? w.w.toUpperCase() : w.w));
    const space = g.measureText(' ').width;
    // wrap into lines
    const lines: number[][] = [[]];
    let lw = 0;
    txt.forEach((w, i) => {
      const ww = g.measureText(w).width;
      if (lw + ww > CW - 140 * S && lines[lines.length - 1].length) {
        lines.push([]);
        lw = 0;
      }
      lines[lines.length - 1].push(i);
      lw += ww + space;
    });
    const lh = st.size * S * 1.15;
    const baseY = CH * st.y - (lines.length - 1) * lh;
    lines.forEach((ids, li) => {
      const total = ids.reduce((a, i) => a + g.measureText(txt[i]).width, 0) + space * (ids.length - 1);
      let x = CW / 2 - total / 2;
      const y = baseY + li * lh;
      for (const i of ids) {
        g.lineWidth = st.outline * S * 2;
        g.strokeStyle = '#000';
        g.strokeText(txt[i], x, y);
        g.fillStyle = i === active ? st.highlight : st.color;
        g.fillText(txt[i], x, y);
        x += g.measureText(txt[i]).width + space;
      }
    });
  }

  // Audio lanes
  const used = new Set<string>();
  const voice = at('A1').length > 0;
  for (const lane of ['A1', 'A2', 'A3'] as const) {
    if (mutedLanes.has(lane)) continue;
    for (const c of at(lane)) {
      if (!c.src || c.muted) continue;
      const key = `${lane}:${c.src}`;
      used.add(key);
      const a = audioFor(key, c.src);
      let vol = Math.pow(10, (c.gain ?? 0) / 20);
      if (lane === 'A2' && c.duck !== false && voice) vol *= 0.3;
      a.volume = Math.max(0, Math.min(1, vol));
      sync(a, c, t, playing);
    }
  }
  for (const [k, a] of audios) if (!used.has(k) && !a.paused) a.pause();
}

export function stopAllMedia() {
  for (const v of videos.values()) v.pause();
  for (const a of audios.values()) a.pause();
}

/** Canvas + playback clock. */
export function Preview() {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const g = canvas.current!.getContext('2d')!;
    let raf = 0;
    let lastNow = performance.now();
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      const s = useEdl.getState();
      if (!s.live) return;
      let t = s.playhead;
      if (s.playing) {
        t += (now - lastNow) / 1000;
        const end = edlDuration(s.live);
        if (t >= end) {
          t = end;
          setPlaying(false);
        }
        setPlayhead(t);
      }
      lastNow = now;
      render(g, s.live, t, s.playing);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      stopAllMedia();
    };
  }, []);
  return (
    <canvas
      ref={canvas}
      width={CW}
      height={CH}
      className="absolute inset-y-0 left-1/2 h-full w-auto -translate-x-1/2 rounded-[6px] bg-black"
      style={{ aspectRatio: '9 / 16' }}
    />
  );
}
