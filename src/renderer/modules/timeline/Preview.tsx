/**
 * Preview compositor: draws the timeline at the playhead onto a 9:16 canvas, the same way the
 * export renders it (cover-crop + punch-in, looks, b-roll over camera, PiP, titles, graphics,
 * captions with the active word highlighted). Media elements are pooled by source and kept in
 * sync with the playhead; audio plays from the A lanes.
 */
import { useEffect, useRef, useState } from 'react';
import { setRegion, stopDrawing, useFxUi } from '../../lib/fxUi';
import { clipEnd, edlDuration, type Clip, type Edl } from '@shared/edl';
import { captionStyle, clipWords, GRAPHIC, TITLE } from '@shared/captions';
import { LOOKS, type LookPreset } from '@shared/audio';
import { blinkOn, cameraAt, counterValue, floatAlpha, floatDy, popScale } from '@shared/fx';
import { trackAt, unionBox } from '@shared/track';
import { setPlayhead, setPlaying, useEdl } from '../../lib/edlStore';

// Canvas size follows the timeline's format (long side 960 px); S = canvas px per export px.
let CW = 540;
let CH = 960;
let S = CW / 1080;
function setFormat(w: number, h: number) {
  const long = 960;
  CW = w >= h ? long : Math.round((long * w) / h);
  CH = w >= h ? Math.round((long * h) / w) : long;
  S = CW / w;
}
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

// Scratch canvas for tinting through outline masks.
let tint: HTMLCanvasElement | null = null;

// Offscreen picture layer, so punch zoom / shake can transform the video like the export does.
let layerCanvas: HTMLCanvasElement | null = null;
function layer() {
  layerCanvas ??= document.createElement('canvas');
  if (layerCanvas.width !== CW || layerCanvas.height !== CH) Object.assign(layerCanvas, { width: CW, height: CH });
  return layerCanvas.getContext('2d')!;
}

export function render(out: CanvasRenderingContext2D, e: Edl, t: number, playing: boolean) {
  setFormat(e.width, e.height);
  if (out.canvas.width !== CW || out.canvas.height !== CH) Object.assign(out.canvas, { width: CW, height: CH });
  let g = layer();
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

  // Picture → screen, through zoom / shake
  const fxAll = hidden.has('X1') ? [] : e.clips.filter((c) => c.lane === 'X1' && c.fx);
  const cam = cameraAt(fxAll, t);
  out.fillStyle = '#000';
  out.fillRect(0, 0, CW, CH);
  if (cam.scale === 1 && !cam.dx && !cam.dy) out.drawImage(layerCanvas!, 0, 0);
  else {
    const z = cam.scale * (cam.dx || cam.dy ? 1.06 : 1);
    const w = CW / z;
    const h = CH / z;
    const x = Math.max(0, Math.min(CW - w, CW * (cam.cx + cam.dx) - w / 2));
    const y = Math.max(0, Math.min(CH - h, CH * (cam.cy + cam.dy) - h / 2));
    out.drawImage(layerCanvas!, x, y, w, h, 0, 0, CW, CH);
  }
  g = out;
  const fxNow = fxAll.filter((c) => t >= c.start && t < clipEnd(c));
  // Flash / blink / tint
  for (const c of fxNow) {
    if (c.fx!.type !== 'flash') continue;
    const fx = c.fx!;
    if (!blinkOn(fx.count, t - c.start, c.duration)) continue;
    if (fx.mask) {
      // Outline: tint only the object's pixels (mask in source framing, cover-cropped like the video)
      const idx = Math.max(0, Math.min(fx.mask.count - 1, Math.floor((t - c.start - fx.mask.t0) * fx.mask.fps)));
      const im = imageFor(`${fx.mask.base}/m_${String(idx).padStart(5, '0')}.png`);
      if (im.complete && im.naturalWidth) {
        tint ??= document.createElement('canvas');
        if (tint.width !== CW || tint.height !== CH) Object.assign(tint, { width: CW, height: CH });
        const tg = tint.getContext('2d')!;
        tg.globalCompositeOperation = 'source-over';
        tg.clearRect(0, 0, CW, CH);
        tg.fillStyle = fx.color;
        tg.fillRect(0, 0, CW, CH);
        tg.globalCompositeOperation = 'destination-in';
        drawCover(tg, im, im.naturalWidth, im.naturalHeight, fx.mask.punch);
        g.save();
        g.globalAlpha = fx.opacity;
        g.drawImage(tint, 0, 0);
        g.restore();
      }
      continue;
    }
    const boxes = fx.track?.length ? trackAt(fx.track, t - c.start) : [fx.region ?? { x: 0, y: 0, w: 1, h: 1 }];
    g.save();
    g.globalAlpha = fx.opacity;
    g.fillStyle = fx.color;
    for (const r of boxes) g.fillRect(r.x * CW, r.y * CH, r.w * CW, r.h * CH);
    g.restore();
  }
  // Stickers + counter icons
  for (const c of fxNow) {
    const fx = c.fx!;
    const rel = t - c.start;
    if (fx.type === 'sticker' || (fx.type === 'counter' && fx.icon)) {
      const im = imageFor(fx.type === 'sticker' ? fx.image : fx.icon!);
      if (!im.complete || !im.naturalWidth) continue;
      const sc = fx.type === 'sticker' && fx.anim !== 'none' ? popScale(rel) : 1;
      const w = fx.size * CW * sc;
      const h = (w * im.naturalHeight) / im.naturalWidth;
      const dy = fx.type === 'sticker' && fx.anim === 'float' ? floatDy(rel) * CH : 0;
      const u = fx.type === 'sticker' && fx.track?.length ? unionBox(trackAt(fx.track, rel)) : null;
      const ax = u ? u.x + u.w / 2 : fx.x;
      const ay = u ? Math.max(0.04, u.y - 0.03) : fx.y;
      g.save();
      if (fx.type === 'sticker' && fx.anim === 'float') g.globalAlpha = floatAlpha(rel, c.duration);
      g.drawImage(im, ax * CW - w / 2, ay * CH - h / 2 + dy, w, h);
      g.restore();
    }
  }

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

  // Effect text: pop-ups, "+1" labels, counters (top layer, like the export)
  const fxText = (text: string, x: number, y: number, size: number, color: string, align: CanvasTextAlign, scale: number, alpha = 1) => {
    if (scale <= 0) return;
    g.save();
    g.globalAlpha = alpha;
    g.translate(x * CW, y * CH);
    g.scale(scale, scale);
    g.font = `${size * S}px "Inter ExtraBold", Inter, sans-serif`;
    g.textAlign = align;
    g.textBaseline = 'middle';
    g.lineJoin = 'round';
    g.lineWidth = 12 * S;
    g.strokeStyle = '#000';
    g.strokeText(text, 0, 0);
    g.fillStyle = color;
    g.fillText(text, 0, 0);
    g.restore();
  };
  for (const c of fxNow) {
    const fx = c.fx!;
    const rel = t - c.start;
    const fl = (a: string) => (a === 'float' ? floatDy(rel) : 0);
    const fa = (a: string) => (a === 'float' ? floatAlpha(rel, c.duration) : 1);
    if (fx.type === 'text') fxText(fx.text, fx.x, fx.y + fl(fx.anim), fx.size, fx.color, 'center', fx.anim === 'none' ? 1 : popScale(rel), fa(fx.anim));
    if (fx.type === 'sticker' && fx.label) fxText(fx.label, fx.x + fx.size * 0.6, fx.y + fl(fx.anim), fx.size * e.width * 0.75, '#ffffff', 'left', fx.anim === 'none' ? 1 : popScale(rel), fa(fx.anim));
    if (fx.type === 'counter') {
      const last = [0, ...fx.steps].filter((s2) => s2 <= rel).pop() ?? 0;
      const sinceStep = rel - last;
      const bump = sinceStep < 0.24 && (last > 0 || fx.steps[0] === 0) ? (sinceStep < 0.12 ? 1 + (sinceStep / 0.12) * 0.3 : 1.3 - ((sinceStep - 0.12) / 0.12) * 0.3) : 1;
      fxText(`${fx.prefix}${counterValue(fx, rel)}`, fx.icon ? fx.x + fx.size * 0.65 : fx.x, fx.y, fx.size * e.width * 0.9, '#ffffff', 'left', bump);
    }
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
  const w = useEdl((st) => st.live?.width ?? 1080);
  const h = useEdl((st) => st.live?.height ?? 1920);
  return (
    <div className={w >= h ? 'absolute inset-x-0 top-1/2 -translate-y-1/2' : 'absolute inset-y-0 left-1/2 h-full -translate-x-1/2'} style={{ aspectRatio: `${w} / ${h}`, maxHeight: '100%', maxWidth: '100%', margin: w >= h ? 'auto' : undefined }}>
      <canvas ref={canvas} width={CW} height={CH} className="h-full w-full rounded-[6px] bg-black" />
      <RegionOverlay />
    </div>
  );
}

/** Drag a box on the preview (for effects that target an object). Normalised 0..1. */
function RegionOverlay() {
  const drawing = useFxUi((s) => s.drawing);
  const region = useFxUi((s) => s.region);
  const prompt = useFxUi((s) => s.prompt);
  const [drag, setDrag] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const norm = (e: React.PointerEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    return { x: Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), y: Math.max(0, Math.min(1, (e.clientY - r.top) / r.height)) };
  };
  const box = drag
    ? { x: Math.min(drag.x0, drag.x1), y: Math.min(drag.y0, drag.y1), w: Math.abs(drag.x1 - drag.x0), h: Math.abs(drag.y1 - drag.y0) }
    : region;
  return (
    <div
      className={drawing ? 'absolute inset-0 cursor-crosshair' : 'pointer-events-none absolute inset-0'}
      onPointerDown={(e) => {
        if (!drawing) return;
        (e.target as HTMLElement).setPointerCapture(e.pointerId);
        const p = norm(e);
        setDrag({ x0: p.x, y0: p.y, x1: p.x, y1: p.y });
      }}
      onPointerMove={(e) => drag && setDrag({ ...drag, ...(({ x, y }) => ({ x1: x, y1: y }))(norm(e)) })}
      onPointerUp={() => {
        if (!drag) return;
        const b = { x: Math.min(drag.x0, drag.x1), y: Math.min(drag.y0, drag.y1), w: Math.abs(drag.x1 - drag.x0), h: Math.abs(drag.y1 - drag.y0) };
        setDrag(null);
        if (b.w > 0.02 && b.h > 0.02) {
          setRegion({ x: +b.x.toFixed(4), y: +b.y.toFixed(4), w: +b.w.toFixed(4), h: +b.h.toFixed(4) });
          stopDrawing();
        }
      }}
    >
      {drawing && !drag && (
        <div className="pointer-events-none absolute inset-x-2 top-2 rounded-[6px] bg-black/75 px-2 py-1.5 text-center text-[12px] font-semibold text-gold">{prompt}</div>
      )}
      {box && (
        <div
          className="pointer-events-none absolute border-2 border-dashed border-gold bg-gold/10"
          style={{ left: `${box.x * 100}%`, top: `${box.y * 100}%`, width: `${box.w * 100}%`, height: `${box.h * 100}%` }}
        />
      )}
    </div>
  );
}
