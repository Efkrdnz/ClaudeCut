/**
 * Preview compositor: draws the timeline at the playhead onto a 9:16 canvas, the same way the
 * export renders it (cover-crop + punch-in, looks, b-roll over camera, PiP, titles, graphics,
 * captions with the active word highlighted). Media elements are pooled by source and kept in
 * sync with the playhead; audio plays from the A lanes.
 */
import { drawMgClip } from '@shared/mgClip';
import { mgBounds, mgFollowOffset } from '@shared/mg';
import { useEffect, useRef, useState } from 'react';
import { setRegion, stopDrawing, stopCrop, useCropUi, useFxUi } from '../../lib/fxUi';
import { BLEND_IMPL, PICTURE_LANES, isPicture, clipEnd, cropOf, edlDuration, flowClip, pictureFit, spdAt, srcAt, type Clip, type Edl } from '@shared/edl';
import { captionStyle, clipWords, GRAPHIC, TITLE } from '@shared/captions';
import { LOOKS, type LookPreset } from '@shared/audio';
import { blinkOn, cameraAt, counterValue, floatAlpha, floatDy, maskIndex, outlineBox, outlineWidth, popScale } from '@shared/fx';
import { trackAt, unionBox } from '@shared/track';
import { colorAnimated, colorAt, hslAt, snapAnimated, toneAnimated, toneTableAt, vignetteAt, fadeAt, propAt, textStyleOf, transformAt, type TextStyle } from '@shared/anim';
import { audioLayersAt, laneLayersAt, RGB_MAX, TRANS_BLUR, transLook } from '@shared/transitions';
import { applyGlitch } from '../../lib/glFx';
import { applyKey } from '../../lib/glKey';
import { MatteOverlay } from './MatteDraw';
import { matteAt, matteOn, matteSize, matteTracked, rasterMatte } from '@shared/matte';
import { burnFrame, leakFrame, LEAK_H, LEAK_W, pixelBlock, STROBE_HZ, VFX_BLUR, VFX_MIXED, vfxEnv, VHS_LINES, vfxTick, type LeakPalette, type VfxKind } from '@shared/vfx';
import { colorAffine, curvesLut, toneNeutral, isNeutral, svgMatrix, vignetteOn, vignetteRadii, type ColorAdjust, type Curves, type Vignette } from '@shared/color';
import { bake3d, BAKE_N, HALD_N, parseCube, type CubeLut, type Wheels } from '@shared/lut';
import { gradeOf, lut3dKey, needs3d, type Grade } from '@shared/grade';
import { applyLut3d } from '../../lib/glLut';
import { apply, preview, setPlayhead, setPlaying, useEdl } from '../../lib/edlStore';
import { setProp, type Prop } from '@shared/anim';
import { updateClip } from '@shared/edl';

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

/**
 * Redraw-on-change: while paused the preview is drawn again only when something it shows may have changed
 * (the edit, the playhead, a video frame arriving after a seek, an image or font loading), not 60 times a
 * second. Anything that changes what the preview shows outside those can call invalidatePreview().
 */
let dirtyFrames = 2;
export function invalidatePreview() {
  dirtyFrames = Math.max(dirtyFrames, 3); // a few frames: some drawing finishes asynchronously (LUTs, masks)
}
const images = new Map<string, HTMLImageElement>();

function videoFor(src: string, slot = 0) {
  const key = slot ? `${src}#${slot}` : src;
  let v = videos.get(key);
  if (!v) {
    v = document.createElement('video');
    for (const ev of ['loadeddata', 'seeked', 'canplay']) v.addEventListener(ev, invalidatePreview);
    v.src = src;
    v.muted = true;
    v.preload = 'auto';
    v.playsInline = true;
    videos.set(key, v);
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
    i.onload = invalidatePreview;
    i.src = src;
    images.set(src, i);
  }
  return i;
}

/** Natural size of a clip's media, once loaded (0×0 before). */
export function mediaSize(src: string): { w: number; h: number } {
  if (IMAGE.test(src)) {
    const im = images.get(src);
    return { w: im?.naturalWidth ?? 0, h: im?.naturalHeight ?? 0 };
  }
  const v = videos.get(src);
  return { w: v?.videoWidth ?? 0, h: v?.videoHeight ?? 0 };
}

/** Keep a media element at the right source time for a clip. */
function sync(el: HTMLMediaElement, c: Clip, t: number, playing: boolean) {
  const want = srcAt(c, t);
  // speed ramps: the playback rate follows the curve frame by frame
  const rate = spdAt(c, Math.max(0, Math.min(c.duration, t - c.start)));
  if (Math.abs(el.playbackRate - rate) > 1e-3) el.playbackRate = Math.max(0.0625, Math.min(16, rate));
  const tol = playing ? 0.25 * Math.max(1, rate) : 0.04;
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

// ── 3D LUT stage (HSL bands, imported .cube) ──
const cubes = new Map<string, CubeLut | 'loading' | 'error'>();
const baked = new Map<string, Float32Array>();
let lutOut: HTMLCanvasElement | null = null;
let lutIn: HTMLCanvasElement | null = null;
/** The baked 3D table for a grade, or null while its .cube file is still loading. */
function lut3dFor(gr: Grade, n = BAKE_N): { key: string; data: Float32Array; n: number } | null {
  let cube: CubeLut | null = null;
  if (gr.lut?.src) {
    const st = cubes.get(gr.lut.src);
    if (!st) {
      cubes.set(gr.lut.src, 'loading');
      fetch(gr.lut.src)
        .then((r) => r.text())
        .then((txt) => {
          cubes.set(gr.lut!.src, parseCube(txt));
          invalidatePreview();
        })
        .catch(() => cubes.set(gr.lut!.src, 'error'));
      return null;
    }
    if (st === 'loading') return null;
    if (st !== 'error') cube = st;
  }
  const key = `${n}:${lut3dKey(gr)}`;
  let data = baked.get(key);
  if (!data) {
    data = bake3d({ hsl: gr.hsl, lut: cube, intensity: gr.lut?.intensity ?? 1 }, n);
    if (baked.size > 24) baked.delete(baked.keys().next().value!);
    baked.set(key, data);
  }
  return { key, data, n };
}
/** Grade at time: HSL from its snapshots when animated (baked on the smaller grid the export streams). */
function gradeAt(c: Clip, rel: number): { gr: Grade; n: number } {
  const gr = gradeOf(c);
  if (!snapAnimated(c, 'hsl')) return { gr, n: BAKE_N };
  return { gr: { ...gr, hsl: hslAt(c, rel) }, n: HALD_N };
}

/** A clip's picture, centred in the frame: cropped (fits) or not (covers); in crop mode the whole source at a frozen scale. */
function drawPicture(g: CanvasRenderingContext2D, c: Clip, src: CanvasImageSource, sw: number, sh: number, e: Edl, t = 0) {
  if (!sw || !sh) return;
  // HSL / imported LUT: grade the frame first (colour + tone via the canvas filter, then the 3D LUT on the GPU)
  const { gr, n: lutN } = gradeAt(c, Math.max(0, Math.min(c.duration, t - c.start)));
  const lut3 = needs3d(gr) && useCropUi.getState().id !== c.id ? lut3dFor(gr, lutN) : null;
  if (lut3) {
    const k = Math.min(1, 1280 / sw);
    const w = Math.max(2, Math.round(sw * k));
    const h = Math.max(2, Math.round(sh * k));
    lutIn ??= document.createElement('canvas');
    if (lutIn.width !== w || lutIn.height !== h) Object.assign(lutIn, { width: w, height: h });
    const ig = lutIn.getContext('2d')!;
    ig.filter = filterFor(c, t);
    ig.clearRect(0, 0, w, h);
    ig.drawImage(src, 0, 0, w, h);
    ig.filter = 'none';
    lutOut ??= document.createElement('canvas');
    const res = applyLut3d(lutIn, w, h, lut3.key, lut3.data, lut3.n, lutOut);
    if (res) {
      const prev = g.filter;
      g.filter = 'none';
      drawPicture(g, { ...c, hsl: undefined, lut: undefined, snaps: c.snaps ? { ...c.snaps, hsl: undefined } : undefined }, res, w, h, e, t);
      g.filter = prev;
      return;
    }
  }
  const cr = useCropUi.getState();
  if (cr.id === c.id) {
    const k = cr.kv * S;
    const cp = cr.c0; // the whole picture stays put while you drag the crop
    const dx = (sw * (cp.r - cp.l) * k) / 2;
    const dy = (sh * (cp.b - cp.t) * k) / 2;
    g.drawImage(src, CW / 2 - (sw * k) / 2 + dx, CH / 2 - (sh * k) / 2 + dy, sw * k, sh * k);
    return;
  }
  const f = pictureFit(c, sw, sh, e.width, e.height);
  g.drawImage(src, f.sx, f.sy, f.cw, f.ch, CW / 2 - (f.w * S) / 2, CH / 2 - (f.h * S) / 2, f.w * S, f.h * S);
  const vg = vignetteAt(c, Math.max(0, Math.min(c.duration, t - c.start)));
  if (vg) drawVignette(g, vg, CW / 2 - (f.w * S) / 2, CH / 2 - (f.h * S) / 2, f.w * S, f.h * S);
}

/** Colour adjustments → an SVG colour-matrix filter (same maths as the export), referenced as url(#id). */
const colorFilters = new Map<string, string>();
let svgHost: SVGSVGElement | null = null;
const slotFilters = new Map<string, SVGFEColorMatrixElement>();
export function colorFilter(a?: ColorAdjust | null, slot?: string): string {
  if (isNeutral(a)) return '';
  const values = svgMatrix(colorAffine(a!));
  // Animated colour: one filter per clip whose matrix is updated each frame (no new filter per value)
  if (slot) {
    let fe = slotFilters.get(slot);
    if (!fe) {
      colorFilter({ brightness: 0.0001 }); // makes sure the <svg> host exists
      const NS = 'http://www.w3.org/2000/svg';
      const f = document.createElementNS(NS, 'filter');
      f.setAttribute('id', `ark-cs-${slot}`);
      f.setAttribute('color-interpolation-filters', 'sRGB');
      fe = document.createElementNS(NS, 'feColorMatrix') as SVGFEColorMatrixElement;
      fe.setAttribute('type', 'matrix');
      f.appendChild(fe);
      svgHost!.appendChild(f);
      slotFilters.set(slot, fe);
    }
    if (fe.getAttribute('values') !== values) fe.setAttribute('values', values);
    return `url(#ark-cs-${slot})`;
  }
  let id = colorFilters.get(values);
  if (!id) {
    const NS = 'http://www.w3.org/2000/svg';
    if (!svgHost) {
      svgHost = document.createElementNS(NS, 'svg');
      svgHost.setAttribute('width', '0');
      svgHost.setAttribute('height', '0');
      svgHost.style.position = 'absolute';
      document.body.appendChild(svgHost);
    }
    id = `ark-cm-${colorFilters.size}`;
    const f = document.createElementNS(NS, 'filter');
    f.setAttribute('id', id);
    f.setAttribute('color-interpolation-filters', 'sRGB');
    const m = document.createElementNS(NS, 'feColorMatrix');
    m.setAttribute('type', 'matrix');
    m.setAttribute('values', values);
    f.appendChild(m);
    svgHost.appendChild(f);
    colorFilters.set(values, id);
  }
  return `url(#${id})`;
}

/** Curves → SVG feComponentTransfer tables (the same 256-entry LUT the export writes). */
const curveFilters = new Map<string, string>();
const toneSlots = new Map<string, { funcs: SVGElement[]; key: string }>();
export function curvesFilter(cv?: Curves | null, wh?: Wheels | null, slot?: string, table?: { r: number[]; g: number[]; b: number[] }): string {
  if (!table && toneNeutral(cv, wh)) return '';
  const key = table ? table.r.join(',') + table.g.join(',') + table.b.join(',') : JSON.stringify([cv ?? null, wh ?? null]);
  // Animated wheels: one filter per clip whose tables are rewritten when the values change
  if (slot) {
    let st = toneSlots.get(slot);
    if (!st) {
      colorFilter({ brightness: 0.0001 });
      const NS = 'http://www.w3.org/2000/svg';
      const f = document.createElementNS(NS, 'filter');
      f.setAttribute('id', `ark-cvs-${slot}`);
      f.setAttribute('color-interpolation-filters', 'sRGB');
      const ct = document.createElementNS(NS, 'feComponentTransfer');
      const funcs = (['feFuncR', 'feFuncG', 'feFuncB'] as const).map((tag) => {
        const fn = document.createElementNS(NS, tag);
        fn.setAttribute('type', 'table');
        ct.appendChild(fn);
        return fn;
      });
      f.appendChild(ct);
      svgHost!.appendChild(f);
      st = { funcs, key: '' };
      toneSlots.set(slot, st);
    }
    if (st.key !== key) {
      const lut = table ?? curvesLut(cv ?? {}, wh ?? undefined);
      [lut.r, lut.g, lut.b].forEach((vals, i) => st!.funcs[i].setAttribute('tableValues', vals.join(' ')));
      st.key = key;
    }
    return `url(#ark-cvs-${slot})`;
  }
  let id = curveFilters.get(key);
  if (!id) {
    colorFilter({ brightness: 0.0001 });
    const NS = 'http://www.w3.org/2000/svg';
    id = `ark-cv-${curveFilters.size}`;
    const f = document.createElementNS(NS, 'filter');
    f.setAttribute('id', id);
    f.setAttribute('color-interpolation-filters', 'sRGB');
    const ct = document.createElementNS(NS, 'feComponentTransfer');
    const lut = curvesLut(cv ?? {}, wh ?? undefined);
    for (const [tag, vals] of [
      ['feFuncR', lut.r],
      ['feFuncG', lut.g],
      ['feFuncB', lut.b],
    ] as const) {
      const fn = document.createElementNS(NS, tag);
      fn.setAttribute('type', 'table');
      fn.setAttribute('tableValues', vals.join(' '));
      ct.appendChild(fn);
    }
    f.appendChild(ct);
    svgHost!.appendChild(f);
    curveFilters.set(key, id);
  }
  return `url(#${id})`;
}

/** Elliptical vignette over a picture rect (same smoothstep falloff as the export's mask). */
export function drawVignette(g: CanvasRenderingContext2D, v: Vignette, x: number, y: number, w: number, h: number) {
  if (!vignetteOn(v)) return;
  const { r0, r1 } = vignetteRadii(v);
  g.save();
  g.filter = 'none';
  g.beginPath();
  g.rect(x, y, w, h);
  g.clip();
  g.translate(x + w / 2, y + h / 2);
  g.scale(w / 2, h / 2);
  const grad = g.createRadialGradient(0, 0, r0, 0, 0, r1);
  const rgb = v.amount > 0 ? '0,0,0' : '255,255,255';
  for (let i = 0; i <= 8; i++) {
    const s = i / 8;
    grad.addColorStop(s, `rgba(${rgb},${(Math.abs(v.amount) * s * s * (3 - 2 * s)).toFixed(4)})`);
  }
  g.fillStyle = grad;
  g.fillRect(-2, -2, 4, 4);
  g.restore();
}

function filterFor(c: Clip, t: number) {
  const parts: string[] = [];
  const cf = colorAnimated(c) ? colorFilter(colorAt(c, Math.max(0, Math.min(c.duration, t - c.start))), c.id) : colorFilter(c.color);
  if (cf) parts.push(cf);
  const cv = toneAnimated(c) ? curvesFilter(null, null, c.id, toneTableAt(c, Math.max(0, Math.min(c.duration, t - c.start)))) : curvesFilter(c.curves, c.wheels);
  if (cv) parts.push(cv);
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

/** Styled text centred on (CW/2, cy): fill, outline, optional box; multiple lines with \n. */
const fontLoads = new Set<string>();
export function freeText(g: CanvasRenderingContext2D, text: string, st: TextStyle, cy: number) {
  g.font = `${st.size * S}px "${st.font}", Inter, sans-serif`;
  if (!fontLoads.has(st.font)) {
    fontLoads.add(st.font);
    document.fonts.load(`40px "${st.font}"`).catch(() => {});
  }
  g.textBaseline = 'middle';
  g.textAlign = st.align;
  g.lineJoin = 'round';
  const lines = text.split('\n');
  const lh = st.size * S * 1.15;
  const ax = st.align === 'left' ? -1 : st.align === 'right' ? 1 : 0;
  const widths = lines.map((l) => g.measureText(l).width);
  const maxW = Math.max(...widths);
  const x0 = CW / 2 + (ax * maxW) / 2;
  lines.forEach((l, i) => {
    const y = cy + (i - (lines.length - 1) / 2) * lh;
    if (st.bg) {
      const w = widths[i];
      const left = st.align === 'left' ? x0 : st.align === 'right' ? x0 - w : x0 - w / 2;
      const pad = st.size * S * 0.25;
      g.fillStyle = st.bg;
      roundRect(g, left - pad, y - lh / 2, w + pad * 2, lh, 6);
      g.fill();
    }
    if (st.strokeWidth > 0) {
      g.lineWidth = st.strokeWidth * S * 2;
      g.strokeStyle = st.stroke;
      g.strokeText(l, x0, y);
    }
    g.fillStyle = st.color;
    g.fillText(l, x0, y);
  });
}

// Scratch canvas for adjustment layers.
let adjCanvas: HTMLCanvasElement | null = null;
// Scratch canvas for tinting through outline masks.
let tint: HTMLCanvasElement | null = null;

// ── Picture effects (vfx.ts), applied to the picture layer in place ──
let vfxA: HTMLCanvasElement | null = null;
let vfxB: HTMLCanvasElement | null = null;
let grainC: HTMLCanvasElement | null = null;
const scratch = (c: HTMLCanvasElement | null, w: number, h: number) => {
  const x = c ?? document.createElement('canvas');
  if (x.width !== w || x.height !== h) Object.assign(x, { width: w, height: h });
  return x;
};
/** Moving noise, drawn over the picture with 'overlay' (film grain / VHS noise). */
function grain(g: CanvasRenderingContext2D, alpha: number) {
  grainC = scratch(grainC, 320, 180);
  const gc = grainC.getContext('2d')!;
  const im = gc.createImageData(320, 180);
  for (let i = 0; i < im.data.length; i += 4) {
    const v = Math.random() * 255;
    im.data[i] = im.data[i + 1] = im.data[i + 2] = v;
    im.data[i + 3] = 255;
  }
  gc.putImageData(im, 0, 0);
  g.save();
  g.globalAlpha = alpha;
  g.globalCompositeOperation = 'overlay';
  g.imageSmoothingEnabled = false;
  g.drawImage(grainC, 0, 0, CW, CH);
  g.restore();
}
function replaceWith(g: CanvasRenderingContext2D, src: CanvasImageSource, filter = 'none') {
  g.save();
  g.filter = filter;
  g.globalCompositeOperation = 'copy';
  g.drawImage(src, 0, 0, CW, CH);
  g.restore();
}
let vfxO: HTMLCanvasElement | null = null;
let leakC: HTMLCanvasElement | null = null;
/** A light leak: soft glows (vfx.ts formula, small and scaled up) screen-blended onto the picture. */
function drawLeak(g: CanvasRenderingContext2D, pal: LeakPalette, rel: number, k: number) {
  leakC = scratch(leakC, LEAK_W, LEAK_H);
  const lc = leakC.getContext('2d')!;
  const im = lc.createImageData(LEAK_W, LEAK_H);
  leakFrame(pal, rel, k, im.data);
  lc.putImageData(im, 0, 0);
  g.save();
  g.globalCompositeOperation = 'screen';
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = 'high';
  g.drawImage(leakC, 0, 0, CW, CH);
  g.restore();
}
/** A film burn: hot blooms (vfx.ts formula, small and scaled up) added on top. */
function drawBurn(g: CanvasRenderingContext2D, rel: number, dur: number, k: number) {
  leakC = scratch(leakC, LEAK_W, LEAK_H);
  const lc = leakC.getContext('2d')!;
  const im = lc.createImageData(LEAK_W, LEAK_H);
  burnFrame(rel, dur, k, im.data);
  lc.putImageData(im, 0, 0);
  g.save();
  g.globalCompositeOperation = 'lighter';
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = 'high';
  g.drawImage(leakC, 0, 0, CW, CH);
  g.restore();
}
/** An effect clip at clip time rel: its strength follows the animation (mixed kinds fade the full effect in and out). */
function animatedVfx(g: CanvasRenderingContext2D, fx: Extract<NonNullable<Clip['fx']>, { type: 'vfx' }>, rel: number, dur: number) {
  const env = vfxEnv(fx.anim, rel, dur, fx.rate, fx.phase);
  if (fx.kind === 'leak') return drawLeak(g, fx.palette ?? 'warm', rel, fx.amount * env);
  if (fx.kind === 'burn') return drawBurn(g, rel, dur, fx.amount * env);
  if (!VFX_MIXED.has(fx.kind) || !fx.anim || fx.anim === 'steady') return applyVfx(g, fx.kind, fx.amount * env, rel);
  if (env <= 0.001) return;
  vfxO = scratch(vfxO, CW, CH);
  const o = vfxO.getContext('2d')!;
  o.clearRect(0, 0, CW, CH);
  o.drawImage(g.canvas, 0, 0);
  applyVfx(g, fx.kind, fx.amount, rel);
  if (env < 0.999) {
    g.save();
    g.globalAlpha = 1 - env;
    g.drawImage(vfxO, 0, 0);
    g.restore();
  }
}
function applyVfx(g: CanvasRenderingContext2D, kind: VfxKind, a: number, rel: number) {
  if (a <= 0.001) return;
  const cv = g.canvas as HTMLCanvasElement;
  const copy = () => {
    vfxA = scratch(vfxA, CW, CH);
    const x = vfxA.getContext('2d')!;
    x.clearRect(0, 0, CW, CH);
    x.drawImage(cv, 0, 0);
    return vfxA;
  };
  if (kind === 'glitch' || kind === 'rgb') {
    vfxB = scratch(vfxB, CW, CH);
    const res = applyGlitch(copy(), (kind === 'glitch' ? 0.6 : 1) * a * RGB_MAX, kind === 'glitch' ? a : 0, vfxTick(rel), vfxB);
    if (res) replaceWith(g, res);
  } else if (kind === 'blur') replaceWith(g, copy(), `blur(${(a * VFX_BLUR * CW).toFixed(2)}px)`);
  else if (kind === 'bw') replaceWith(g, copy(), `grayscale(${a.toFixed(3)})`);
  else if (kind === 'invert') replaceWith(g, copy(), `invert(${a.toFixed(3)})`);
  else if (kind === 'pixelate') {
    const bs = pixelBlock(a, CW);
    const w = Math.max(1, Math.round(CW / bs));
    const h = Math.max(1, Math.round(CH / bs));
    vfxB = scratch(vfxB, w, h);
    const x = vfxB.getContext('2d')!;
    x.imageSmoothingEnabled = true;
    x.drawImage(cv, 0, 0, w, h);
    g.save();
    g.imageSmoothingEnabled = false;
    g.globalCompositeOperation = 'copy';
    g.drawImage(vfxB, 0, 0, CW, CH);
    g.restore();
  } else if (kind === 'mirror') {
    const src = copy();
    g.save();
    g.translate(CW, 0);
    g.scale(-1, 1);
    g.drawImage(src, 0, 0, CW / 2, CH, 0, 0, CW / 2, CH);
    g.restore();
  } else if (kind === 'strobe') {
    if ((rel * STROBE_HZ) % 1 < 0.5) {
      g.save();
      g.globalAlpha = 0.7 * a;
      g.fillStyle = '#ffffff';
      g.fillRect(0, 0, CW, CH);
      g.restore();
    }
  } else if (kind === 'grain') grain(g, 0.2 * a);
  else if (kind === 'vhs') {
    vfxB = scratch(vfxB, CW, CH);
    const res = applyGlitch(copy(), 0.35 * a * RGB_MAX, 0, 0, vfxB);
    replaceWith(g, res ?? vfxA!, `saturate(${(1 - 0.25 * a).toFixed(3)}) contrast(${(1 + 0.1 * a).toFixed(3)}) blur(${(0.6 * S).toFixed(2)}px)`);
    // scanlines: VHS_LINES dark lines down the frame (the export draws the same grid)
    g.save();
    g.fillStyle = `rgba(0,0,0,${(0.18 * a).toFixed(3)})`;
    const step = CH / VHS_LINES;
    for (let y = 0; y < CH; y += step) g.fillRect(0, y, CW, Math.max(1, step / 3));
    g.restore();
    grain(g, 0.1 * a);
  }
}

// ── Garbage mattes: the shared rasteriser's masks, blurred by the feather, placed where the picture is ──
const matteCache = new Map<string, { keep: HTMLCanvasElement; protect: HTMLCanvasElement }>();
let matteFrameK: HTMLCanvasElement | null = null;
let matteFrameP: HTMLCanvasElement | null = null;
function matteMasks(c: Clip, sw: number, sh: number, e: Edl, rel: number) {
  // shapes that follow something: where they are now (to the frame)
  const m = matteTracked(c.matte) ? matteAt(c.matte!, Math.round(rel * 30) / 30) : c.matte!;
  const cp = cropOf(c);
  const { w, h } = matteSize((sw * (1 - cp.l - cp.r)) / (sh * (1 - cp.t - cp.b)));
  const key = JSON.stringify([m, cp, w, h]);
  let small = matteCache.get(key);
  if (!small) {
    const r = rasterMatte(m, cp, w, h);
    const toCanvas = (bytes: Uint8Array) => {
      const raw = document.createElement('canvas');
      Object.assign(raw, { width: w, height: h });
      const im = raw.getContext('2d')!.createImageData(w, h);
      for (let i = 0; i < bytes.length; i++) {
        im.data[i * 4] = im.data[i * 4 + 1] = im.data[i * 4 + 2] = bytes[i];
        im.data[i * 4 + 3] = 255;
      }
      raw.getContext('2d')!.putImageData(im, 0, 0);
      // feather: a Gaussian blur at mask resolution (the export's gblur)
      const out = document.createElement('canvas');
      Object.assign(out, { width: w, height: h });
      const o = out.getContext('2d')!;
      o.fillStyle = '#000';
      o.fillRect(0, 0, w, h);
      if (m.feather > 0.0005) o.filter = `blur(${(m.feather * w).toFixed(2)}px)`;
      o.drawImage(raw, 0, 0);
      return out;
    };
    small = { keep: toCanvas(r.keep), protect: toCanvas(r.protect) };
    if (matteCache.size > 16) matteCache.delete(matteCache.keys().next().value!);
    matteCache.set(key, small);
  }
  // the masks where drawPicture puts the picture
  const f = pictureFit(c, sw, sh, e.width, e.height);
  const place = (cv: HTMLCanvasElement | null, src: HTMLCanvasElement) => {
    const x = scratch(cv, CW, CH);
    const g = x.getContext('2d')!;
    g.fillStyle = '#000';
    g.fillRect(0, 0, CW, CH);
    g.drawImage(src, CW / 2 - (f.w * S) / 2, CH / 2 - (f.h * S) / 2, f.w * S, f.h * S);
    return x;
  };
  matteFrameK = place(matteFrameK, small.keep);
  matteFrameP = place(matteFrameP, small.protect);
  return { keep: matteFrameK, protect: matteFrameP };
}

// Scratch layer + output for glitch / RGB split transitions.
let fxCanvas: HTMLCanvasElement | null = null;
let fxOut: HTMLCanvasElement | null = null;
let keyOut: HTMLCanvasElement | null = null;
function fxLayer() {
  fxCanvas ??= document.createElement('canvas');
  if (fxCanvas.width !== CW || fxCanvas.height !== CH) Object.assign(fxCanvas, { width: CW, height: CH });
  return fxCanvas.getContext('2d')!;
}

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

  type Look = ReturnType<typeof transLook> | null;
  const drawMedia = (c: Clip, box?: { x: number; y: number; w: number; h: number }, look: Look = null, lookOut: Look = null, slot = 0) => {
    if (!c.src) return;
    g.save();
    g.filter = filterFor(c, t);
    if (!box) {
      // Transform (position / scale / rotation / opacity, keyframed) around the frame centre, then the transition look
      const tr = transformAt(c, Math.max(0, Math.min(c.duration, t - c.start)));
      const alpha = tr.opacity * (look?.alpha ?? 1) * (lookOut?.alpha ?? 1);
      if (alpha <= 0.001) return g.restore();
      const dx = (look?.dx ?? 0) + (lookOut?.dx ?? 0);
      const dy = (look?.dy ?? 0) + (lookOut?.dy ?? 0);
      const sc = tr.scale * (look?.scale ?? 1) * (lookOut?.scale ?? 1);
      const rot = tr.rotation + (look?.rotation ?? 0) + (lookOut?.rotation ?? 0);
      const blur = Math.max(look?.blur ?? 0, lookOut?.blur ?? 0);
      if (blur > 0.002) g.filter = `${g.filter === 'none' ? '' : g.filter} blur(${(blur * TRANS_BLUR * CW).toFixed(2)}px)`.trim();
      g.globalAlpha = alpha;
      // overlays: how the clip mixes with what's underneath (screen makes black disappear, …)
      if (c.blend && c.blend !== 'normal') g.globalCompositeOperation = BLEND_IMPL[c.blend].canvas;
      g.translate(CW / 2 + (tr.x + dx) * CW, CH / 2 + (tr.y + dy) * CH);
      if (rot) g.rotate((rot * Math.PI) / 180);
      if (sc !== 1) g.scale(sc, sc);
      g.translate(-CW / 2, -CH / 2);
      // Wipes reveal the layer itself (the edge moves with it, like the export)
      for (const wp of [look?.wipe, lookOut?.wipe]) {
        if (!wp) continue;
        g.beginPath();
        if (wp.dir === 'left') g.rect(CW * (1 - wp.frac), 0, CW * wp.frac, CH);
        else if (wp.dir === 'right') g.rect(0, 0, CW * wp.frac, CH);
        else if (wp.dir === 'up') g.rect(0, CH * (1 - wp.frac), CW, CH * wp.frac);
        else g.rect(0, 0, CW, CH * wp.frac);
        g.clip();
      }
      // iris: a circle from the centre (radius as a fraction of the half-diagonal)
      for (const ir of [look?.iris, lookOut?.iris]) {
        if (ir == null) continue;
        g.beginPath();
        g.arc(CW / 2, CH / 2, Math.max(0, ir) * Math.hypot(CW / 2, CH / 2), 0, Math.PI * 2);
        g.clip();
      }
    }
    // Glitch / RGB split: draw the picture untransformed into a scratch layer, run it through the shader,
    // then place it with the transform above (the export applies them in the layer's own space too).
    const rgb = Math.max(look?.rgb ?? 0, lookOut?.rgb ?? 0);
    const gl = Math.max(look?.glitch ?? 0, lookOut?.glitch ?? 0);
    const fxOn = !box && (rgb > 0.002 || gl > 0.002);
    const keyed = !box && !!c.key;
    const matted = !box && matteOn(c.matte);
    const gfx = fxOn || keyed || matted;
    const target = gfx ? fxLayer() : g;
    if (gfx) {
      target.clearRect(0, 0, CW, CH);
      target.filter = filterFor(c, t);
    }
    if (IMAGE.test(c.src)) {
      const im = imageFor(c.src);
      if (im.complete) box ? drawCover(g, im, im.naturalWidth, im.naturalHeight, c.punchIn ?? 1, box) : drawPicture(target, c, im, im.naturalWidth, im.naturalHeight, e, t);
    } else {
      const v = videoFor(c.src, slot);
      usedVideos.add(slot ? `${c.src}#${slot}` : c.src);
      sync(v, c, t, playing);
      if (v.readyState >= 2) box ? drawCover(g, v, v.videoWidth, v.videoHeight, c.punchIn ?? 1, box) : drawPicture(target, c, v, v.videoWidth, v.videoHeight, e, t);
    }
    if (gfx) {
      target.filter = 'none';
      const tick = (look?.glitch ?? 0) >= (lookOut?.glitch ?? 0) ? look?.tick ?? 0 : lookOut?.tick ?? 0;
      fxOut ??= document.createElement('canvas');
      // green screen first (on the picture as drawn), then glitch / RGB split
      let src: HTMLCanvasElement = target.canvas;
      if (keyed || matted) {
        keyOut ??= document.createElement('canvas');
        const el = IMAGE.test(c.src) ? imageFor(c.src) : videoFor(c.src, slot);
        const sw = el instanceof HTMLVideoElement ? el.videoWidth : el.naturalWidth;
        const sh = el instanceof HTMLVideoElement ? el.videoHeight : el.naturalHeight;
        const masks = matted && sw && sh ? matteMasks(c, sw, sh, e, t - c.start) : null;
        src = applyKey(src, keyed ? c.key! : null, keyOut, masks) ?? src;
      }
      const res = fxOn ? applyGlitch(src, rgb * RGB_MAX, gl, tick, fxOut) : src;
      // colour is already in the scratch layer: keep only the transition blur here
      const blur = Math.max(look?.blur ?? 0, lookOut?.blur ?? 0);
      g.filter = blur > 0.002 ? `blur(${(blur * TRANS_BLUR * CW).toFixed(2)}px)` : 'none';
      g.drawImage(res ?? target.canvas, 0, 0);
    }
    g.restore();
  };

  const drawLane = (lane: (typeof PICTURE_LANES)[number]) => {
    if (hidden.has(lane)) return;
    const { layers, dips, upcoming } = laneLayersAt(e, lane, t);
    // smooth slow-mo: the optical-flow proxy (same timing, more frames) instead of the source
    for (const l of layers) if (l.c.src) drawMedia(flowClip(l.c), undefined, l.look, l.lookOut, l.slot);
    for (const u0 of upcoming) {
      const u = { ...u0, c: flowClip(u0.c) };
      if (!u.c.src || IMAGE.test(u.c.src) || layers.some((l) => l.slot === u.slot && flowClip(l.c).src === u.c.src)) continue;
      const v = videoFor(u.c.src, u.slot);
      usedVideos.add(u.slot ? `${u.c.src}#${u.slot}` : u.c.src);
      const want = srcAt(u.c, u.from);
      if (v.readyState >= 1 && Math.abs(v.currentTime - want) > 0.05) v.currentTime = Math.max(0, want);
      if (!v.paused) v.pause();
    }
    for (const d of dips) {
      g.save();
      g.globalAlpha = d.alpha;
      g.fillStyle = d.color;
      g.fillRect(0, 0, CW, CH);
      g.restore();
    }
  };
  // bottom to top: main video, b-roll, overlay tracks
  for (const l of PICTURE_LANES) drawLane(l);
  // Adjustment layers: recolour the picture underneath while they're on the timeline
  if (!hidden.has('X1')) {
    for (const c of e.clips) {
      if (c.lane !== 'X1' || c.fx?.type !== 'adjust' || t < c.start || t >= clipEnd(c)) continue;
      const cf = [colorAnimated(c) ? colorFilter(colorAt(c, t - c.start), c.id) : colorFilter(c.fx.color), toneAnimated(c) ? curvesFilter(null, null, c.id, toneTableAt(c, t - c.start)) : curvesFilter(c.fx.curves, c.fx.wheels)].filter(Boolean).join(' ');
      const ga = gradeAt(c, t - c.start);
      const lut3 = needs3d(ga.gr) ? lut3dFor(ga.gr, ga.n) : null;
      const vga = vignetteAt(c, t - c.start);
      if (!cf && !vignetteOn(vga) && !lut3) continue;
      adjCanvas ??= document.createElement('canvas');
      if (adjCanvas.width !== CW || adjCanvas.height !== CH) Object.assign(adjCanvas, { width: CW, height: CH });
      const ag = adjCanvas.getContext('2d')!;
      ag.clearRect(0, 0, CW, CH);
      ag.drawImage(layerCanvas!, 0, 0);
      if (cf) {
        g.save();
        g.filter = cf;
        g.globalCompositeOperation = 'copy';
        g.drawImage(adjCanvas, 0, 0);
        g.restore();
      }
      if (lut3) {
        lutOut ??= document.createElement('canvas');
        const res = applyLut3d(layerCanvas!, CW, CH, lut3.key, lut3.data, lut3.n, lutOut);
        if (res) {
          g.save();
          g.filter = 'none';
          g.globalCompositeOperation = 'copy';
          g.drawImage(res, 0, 0);
          g.restore();
        }
      }
      if (vga) drawVignette(g, vga, 0, 0, CW, CH);
    }
  }
  // Picture effects (X1): glitch, VHS, grain, … on everything drawn so far, while they're on the timeline
  if (!hidden.has('X1'))
    for (const c of e.clips) {
      if (c.lane !== 'X1' || c.fx?.type !== 'vfx' || t < c.start || t >= clipEnd(c)) continue;
      animatedVfx(g, c.fx, t - c.start, c.duration);
    }
  for (const c of v2) {
    if (c.src) continue;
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
      // The object's shape: tint its pixels (or its outline). Nothing outside the tracked stretch.
      const idx = maskIndex(fx.mask, t - c.start);
      if (idx < 0) continue;
      const edge = fx.style === 'outline' && fx.mask.edges;
      const im = imageFor(`${fx.mask.base}/${edge ? 'e' : 'm'}_${String(idx).padStart(5, '0')}.png`);
      if (im.complete && im.naturalWidth) {
        tint ??= document.createElement('canvas');
        if (tint.width !== CW || tint.height !== CH) Object.assign(tint, { width: CW, height: CH });
        const tg = tint.getContext('2d')!;
        tg.globalCompositeOperation = 'source-over';
        tg.clearRect(0, 0, CW, CH);
        tg.fillStyle = fx.color;
        tg.fillRect(0, 0, CW, CH);
        tg.globalCompositeOperation = 'destination-in';
        if (fx.mask.space === 'out') tg.drawImage(im, 0, 0, CW, CH);
        else drawCover(tg, im, im.naturalWidth, im.naturalHeight, fx.mask.punch);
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
    if (fx.style === 'outline') {
      const lw = outlineWidth(e.width, e.height) * S;
      g.strokeStyle = fx.color;
      g.lineWidth = lw;
      for (const r of boxes) {
        const p = outlineBox(r);
        roundRect(g, p.x * CW, p.y * CH, p.w * CW, p.h * CH, Math.min(p.w * CW, p.h * CH) * 0.12);
        g.stroke();
      }
    } else {
      g.fillStyle = fx.color;
      for (const r of boxes) g.fillRect(r.x * CW, r.y * CH, r.w * CW, r.h * CH);
    }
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

  // Motion graphics (the same drawing code the export runs)
  for (const c of at('G1')) {
    if (!c.mg) continue;
    for (const l of c.mg.layers)
      if (l.type === 'text' && l.font && !fontLoads.has(l.font)) {
        fontLoads.add(l.font);
        document.fonts.load(`40px "${l.font}"`).catch(() => {});
      }
    drawMgClip(g, c, t - c.start, CW, CH, (src) => {
      const im = imageFor(src);
      return im.complete && im.naturalWidth ? im : null;
    });
  }

  // Titles / graphics / captions
  for (const c of [...at('T2'), ...at('G1')]) {
    if (!c.text) continue;
    const ts = textStyleOf(c);
    const tr = transformAt(c, t - c.start);
    if (tr.opacity <= 0.001) continue;
    const slot = c.lane === 'T2' ? TITLE : GRAPHIC;
    const ax = CW / 2 + tr.x * CW;
    const ay = (ts ? CH / 2 : CH * slot.y) + tr.y * CH;
    g.save();
    g.globalAlpha = tr.opacity;
    g.translate(ax, ay);
    if (tr.rotation) g.rotate((tr.rotation * Math.PI) / 180);
    if (tr.scale !== 1) g.scale(tr.scale, tr.scale);
    g.translate(-CW / 2, -ay);
    if (ts) freeText(g, c.text, ts, ay);
    else boxedText(g, c.text, ay, slot.font, slot.size, slot.color, slot.box, c.lane === 'T2' ? 18 : 14);
    g.restore();
  }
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
    if (mutedLanes.has(lane) || hidden.has(lane)) continue;
    for (const { c, slot, gain } of audioLayersAt(e, lane, t)) {
      if (!c.src || c.muted) continue;
      const key = `${lane}:${c.src}#${slot}`;
      used.add(key);
      const a = audioFor(key, c.src);
      const rel = Math.max(0, Math.min(c.duration, t - c.start));
      let vol = Math.pow(10, ((c.gain ?? 0) + propAt(c, 'volume', rel)) / 20) * fadeAt(c, rel) * gain;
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

let previewEl: HTMLCanvasElement | null = null;
/** The live preview canvas (for scopes). */
export const getPreviewCanvas = () => previewEl;

/** Canvas + playback clock. */
export function Preview() {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    previewEl = canvas.current;
    const g = canvas.current!.getContext('2d')!;
    let raf = 0;
    let lastNow = performance.now();
    let lastDraw = 0;
    // anything the preview reads that can change while paused
    const unsubs = [useEdl.subscribe(invalidatePreview), useCropUi.subscribe(invalidatePreview), useFxUi.subscribe(invalidatePreview)];
    document.fonts?.addEventListener?.('loadingdone', invalidatePreview);
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      const s = useEdl.getState();
      if (!s.live) return;
      // paused and nothing changed: skip (a slow redraw twice a second catches anything not hooked up)
      if (!s.playing && dirtyFrames <= 0 && now - lastDraw < 500) {
        lastNow = now;
        return;
      }
      if (dirtyFrames > 0) dirtyFrames--;
      lastDraw = now;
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
      unsubs.forEach((u) => u());
      document.fonts?.removeEventListener?.('loadingdone', invalidatePreview);
      stopAllMedia();
    };
  }, []);
  const w = useEdl((st) => st.live?.width ?? 1080);
  const h = useEdl((st) => st.live?.height ?? 1920);
  // Fit the frame inside the available box (contain), whatever its shape.
  const host = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = host.current?.parentElement;
    if (!el) return;
    const ro = new ResizeObserver(() => setBox({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const k = box.w && box.h ? Math.min(box.w / w, box.h / h) : 0;
  return (
    <div ref={host} className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2" style={{ width: Math.floor(w * k), height: Math.floor(h * k) }}>
      <canvas ref={canvas} width={CW} height={CH} className="h-full w-full rounded-[6px] bg-black" />
      <TransformOverlay />
      <CropOverlay />
      <RegionOverlay />
      <MatteOverlay />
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

// ── On-canvas transform handles (CapCut-style) ───────────────────────────────
let measureCtx: CanvasRenderingContext2D | null = null;

/** Box of a visual clip at clip-relative time, in frame fractions: centre, size (before rotation), rotation. */
function layerBox(c: Clip, rel: number, e: Edl) {
  const tr = transformAt(c, rel);
  if (isPicture(c.lane)) {
    // The picture covers the frame (it can overflow it): use the media's own shape.
    let sw = 0;
    let sh = 0;
    if (c.src && IMAGE.test(c.src)) {
      const im = images.get(c.src);
      sw = im?.naturalWidth ?? 0;
      sh = im?.naturalHeight ?? 0;
    } else if (c.src) {
      const v = videos.get(c.src);
      sw = v?.videoWidth ?? 0;
      sh = v?.videoHeight ?? 0;
    }
    const f = sw && sh ? pictureFit(c, sw, sh, e.width, e.height) : null;
    const w = f ? f.w / e.width : 1;
    const h = f ? f.h / e.height : 1;
    return { cx: 0.5 + tr.x, cy: 0.5 + tr.y, w: w * tr.scale, h: h * tr.scale, rot: tr.rotation };
  }
  if (c.lane === 'G1' && c.mg) {
    measureCtx ??= document.createElement('canvas').getContext('2d');
    const b = mgBounds(measureCtx!, c.mg, e.width, e.height);
    if (!b) return null;
    // the clip's transform scales / moves the graphic about the frame centre
    const fo = mgFollowOffset(c.mg, c.start, rel); // following something: the box goes with it
    const bx = (b.x0 + b.x1) / 2 / e.width + fo.dx;
    const by = (b.y0 + b.y1) / 2 / e.height + fo.dy;
    return { cx: 0.5 + tr.x + (bx - 0.5) * tr.scale, cy: 0.5 + tr.y + (by - 0.5) * tr.scale, w: ((b.x1 - b.x0) / e.width) * tr.scale + 0.02, h: ((b.y1 - b.y0) / e.height) * tr.scale + 0.02, rot: tr.rotation };
  }
  if ((c.lane === 'T2' || c.lane === 'G1') && c.text) {
    const ts = textStyleOf(c);
    const slot = c.lane === 'T2' ? TITLE : GRAPHIC;
    measureCtx ??= document.createElement('canvas').getContext('2d');
    const size = ts?.size ?? slot.size;
    measureCtx!.font = `${size}px "${ts?.font ?? slot.font}", Inter, sans-serif`;
    const lines = c.text.split('\n');
    const w = (Math.max(...lines.map((l) => measureCtx!.measureText(l).width)) + size * 0.6) / e.width;
    const h = (lines.length * size * 1.2 + size * 0.3) / e.height;
    // legacy titles hang from their slot (top-centre anchor)
    const cy = ts ? 0.5 + tr.y : slot.y + tr.y + h / 2;
    return { cx: 0.5 + tr.x, cy, w: w * tr.scale, h: h * tr.scale, rot: tr.rotation };
  }
  return null;
}

function TransformOverlay() {
  const live = useEdl((s) => s.live);
  const sel = useEdl((s) => s.selection);
  const t = useEdl((s) => s.playhead);
  const playing = useEdl((s) => s.playing);
  const drawing = useFxUi((s) => s.drawing);
  const cropping = useCropUi((s) => s.id);
  const ref = useRef<HTMLDivElement>(null);
  const c = live?.clips.find((x) => x.id === sel[0] && [...PICTURE_LANES, 'T2', 'G1'].includes(x.lane) && t >= x.start && t < x.start + x.duration);
  if (!live || !c || playing || drawing || cropping) return null;
  const rel = t - c.start;
  const b = layerBox(c, rel, live);
  if (!b) return null;

  const begin = (mode: 'move' | 'scale' | 'rotate') => (ev: React.PointerEvent) => {
    ev.stopPropagation();
    ev.preventDefault();
    const host = ref.current!.getBoundingClientRect();
    const start = { x: ev.clientX, y: ev.clientY };
    const v0 = { x: propAt(c, 'x', rel), y: propAt(c, 'y', rel), scale: propAt(c, 'scale', rel), rotation: propAt(c, 'rotation', rel) };
    const centre = { x: host.left + b.cx * host.width, y: host.top + b.cy * host.height };
    const d0 = Math.hypot(start.x - centre.x, start.y - centre.y) || 1;
    const a0 = Math.atan2(start.y - centre.y, start.x - centre.x);
    let fn: ((e: Edl) => Edl) | null = null;
    const move = (m: PointerEvent) => {
      const patch: Partial<Record<Prop, number>> = {};
      if (mode === 'move') {
        let nx = v0.x + (m.clientX - start.x) / host.width;
        let ny = v0.y + (m.clientY - start.y) / host.height;
        if (!m.shiftKey) {
          // snap to the centre lines
          if (Math.abs(nx) < 0.015) nx = 0;
          if (Math.abs(ny) < 0.015) ny = 0;
        }
        patch.x = nx;
        patch.y = ny;
      } else if (mode === 'scale') {
        patch.scale = Math.max(0.05, (v0.scale * Math.hypot(m.clientX - centre.x, m.clientY - centre.y)) / d0);
      } else {
        let r = v0.rotation + ((Math.atan2(m.clientY - centre.y, m.clientX - centre.x) - a0) * 180) / Math.PI;
        if (!m.shiftKey) {
          const near = Math.round(r / 45) * 45;
          if (Math.abs(r - near) < 4) r = near;
        } else r = Math.round(r / 15) * 15;
        patch.rotation = r;
      }
      fn = (e) => {
        const cur = e.clips.find((x) => x.id === c.id);
        if (!cur) return e;
        let nc = cur;
        for (const [k, v] of Object.entries(patch)) nc = setProp(nc, k as Prop, rel, v!);
        return updateClip(e, c.id, nc);
      };
      preview(fn);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      if (fn) apply(fn, mode === 'move' ? 'Move layer' : mode === 'scale' ? 'Scale layer' : 'Rotate layer');
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const handle = 'absolute h-3 w-3 rounded-full border-2 border-white bg-gold shadow';
  return (
    <div ref={ref} className="pointer-events-none absolute inset-0">
      <div
        data-testid="transform-box"
        className="pointer-events-auto absolute cursor-move border-2 border-white/90 shadow-[0_0_0_1px_rgba(0,0,0,0.5)]"
        style={{ left: `${(b.cx - b.w / 2) * 100}%`, top: `${(b.cy - b.h / 2) * 100}%`, width: `${b.w * 100}%`, height: `${b.h * 100}%`, transform: `rotate(${b.rot}deg)` }}
        onPointerDown={begin('move')}
        title="Drag to move (snaps to centre; Shift = free)"
      >
        {[
          ['-left-1.5 -top-1.5', 'nwse-resize'],
          ['-right-1.5 -top-1.5', 'nesw-resize'],
          ['-left-1.5 -bottom-1.5', 'nesw-resize'],
          ['-right-1.5 -bottom-1.5', 'nwse-resize'],
        ].map(([pos, cur]) => (
          <span key={pos} className={`${handle} ${pos}`} style={{ cursor: cur }} onPointerDown={begin('scale')} title="Drag to scale" />
        ))}
        <span className="absolute -bottom-5 left-1/2 h-5 w-px -translate-x-1/2 bg-white/80" />
        <span className={`${handle} -bottom-8 left-1/2 h-4 w-4 -translate-x-1/2 cursor-grab`} onPointerDown={begin('rotate')} title="Drag to rotate (snaps to 45°; Shift = 15° steps)" />
      </div>
    </div>
  );
}

// ── Crop on the canvas ───────────────────────────────────────────────────────
type CropBox = { l: number; t: number; r: number; b: number };
const MIN_C = 0.05;

function CropOverlay() {
  const crop = useCropUi();
  const live = useEdl((s) => s.live);
  const t = useEdl((s) => s.playhead);
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const k = (ev: KeyboardEvent) => ev.key === 'Escape' && stopCrop();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);
  const c = crop.id ? live?.clips.find((x) => x.id === crop.id) : null;
  useEffect(() => {
    if (crop.id && !c) stopCrop();
  }, [crop.id, c]);
  if (!live || !c?.src) return null;
  const { w: sw, h: sh } = mediaSize(c.src);
  if (!sw || !sh) return null;
  const tr = transformAt(c, Math.max(0, Math.min(c.duration, t - c.start)));
  const cp = cropOf(c);
  const c0 = crop.c0;
  // Whole picture in frame fractions, placed as when crop mode started
  const FW = (sw * crop.kv * tr.scale) / live.width;
  const FH = (sh * crop.kv * tr.scale) / live.height;
  const cx = 0.5 + tr.x;
  const cy = 0.5 + tr.y;
  const left = cx - FW / 2 + (FW * (c0.r - c0.l)) / 2;
  const top = cy - FH / 2 + (FH * (c0.b - c0.t)) / 2;
  const ox = ((c0.l + (1 - c0.l - c0.r) / 2) * 100).toFixed(2);
  const oy = ((c0.t + (1 - c0.t - c0.b) / 2) * 100).toFixed(2);

  const begin = (mode: 'move' | 'l' | 'r' | 't' | 'b' | 'lt' | 'rt' | 'lb' | 'rb') => (ev: React.PointerEvent) => {
    ev.stopPropagation();
    ev.preventDefault();
    const hr = host.current!.getBoundingClientRect();
    const x0 = ev.clientX;
    const y0 = ev.clientY;
    const start = { ...cp };
    const rad = (-tr.rotation * Math.PI) / 180;
    let fn: ((e: Edl) => Edl) | null = null;
    const move = (m: PointerEvent) => {
      // screen delta → picture axes → fraction of the source
      const dxs = m.clientX - x0;
      const dys = m.clientY - y0;
      const ux = (dxs * Math.cos(rad) - dys * Math.sin(rad)) / (FW * hr.width);
      const uy = (dxs * Math.sin(rad) + dys * Math.cos(rad)) / (FH * hr.height);
      const n: CropBox = { ...start };
      const cl = (v: number) => Math.max(0, Math.min(0.95, v));
      if (mode === 'move') {
        const dx = Math.max(-start.l, Math.min(start.r, ux));
        const dy = Math.max(-start.t, Math.min(start.b, uy));
        n.l = start.l + dx;
        n.r = start.r - dx;
        n.t = start.t + dy;
        n.b = start.b - dy;
      } else {
        if (mode.includes('l')) n.l = cl(Math.min(start.l + ux, 1 - start.r - MIN_C));
        if (mode.includes('r')) n.r = cl(Math.min(start.r - ux, 1 - start.l - MIN_C));
        if (mode.includes('t')) n.t = cl(Math.min(start.t + uy, 1 - start.b - MIN_C));
        if (mode.includes('b')) n.b = cl(Math.min(start.b - uy, 1 - start.t - MIN_C));
      }
      const r4 = (v: number) => Math.round(v * 10000) / 10000;
      const nc = { l: r4(n.l), t: r4(n.t), r: r4(n.r), b: r4(n.b) };
      fn = (e) => updateClip(e, c.id, { crop: nc.l || nc.t || nc.r || nc.b ? nc : undefined });
      preview(fn);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      if (fn) apply(fn, 'Crop');
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  const hdl = 'absolute h-3.5 w-3.5 rounded-sm border-2 border-black/60 bg-white';
  const bar = 'absolute bg-white';
  return (
    <div ref={host} className="absolute inset-0 overflow-hidden rounded-[6px]" data-testid="crop-overlay">
      <div className="absolute" style={{ left: `${left * 100}%`, top: `${top * 100}%`, width: `${FW * 100}%`, height: `${FH * 100}%`, transform: `rotate(${tr.rotation}deg)`, transformOrigin: `${ox}% ${oy}%` }}>
        <div
          className="absolute cursor-move border-2 border-white shadow-[0_0_0_9999px_rgba(0,0,0,0.55)]"
          style={{ left: `${cp.l * 100}%`, top: `${cp.t * 100}%`, width: `${(1 - cp.l - cp.r) * 100}%`, height: `${(1 - cp.t - cp.b) * 100}%` }}
          onPointerDown={begin('move')}
          data-testid="crop-box"
        >
          {/* rule-of-thirds guides */}
          <div className="pointer-events-none absolute inset-0 grid grid-cols-3 grid-rows-3">
            {[...Array(9).keys()].map((i) => (
              <span key={i} className="border border-white/25" />
            ))}
          </div>
          <span className={`${bar} -left-1 top-1/2 h-8 w-1.5 -translate-y-1/2 cursor-ew-resize`} onPointerDown={begin('l')} data-testid="crop-l" />
          <span className={`${bar} -right-1 top-1/2 h-8 w-1.5 -translate-y-1/2 cursor-ew-resize`} onPointerDown={begin('r')} data-testid="crop-r" />
          <span className={`${bar} -top-1 left-1/2 h-1.5 w-8 -translate-x-1/2 cursor-ns-resize`} onPointerDown={begin('t')} data-testid="crop-t" />
          <span className={`${bar} -bottom-1 left-1/2 h-1.5 w-8 -translate-x-1/2 cursor-ns-resize`} onPointerDown={begin('b')} data-testid="crop-b" />
          <span className={`${hdl} -left-1.5 -top-1.5 cursor-nwse-resize`} onPointerDown={begin('lt')} />
          <span className={`${hdl} -right-1.5 -top-1.5 cursor-nesw-resize`} onPointerDown={begin('rt')} />
          <span className={`${hdl} -bottom-1.5 -left-1.5 cursor-nesw-resize`} onPointerDown={begin('lb')} />
          <span className={`${hdl} -bottom-1.5 -right-1.5 cursor-nwse-resize`} onPointerDown={begin('rb')} />
        </div>
      </div>
      <button onClick={stopCrop} className="btn-gold absolute right-2 top-2 h-7 rounded-[6px] px-3 text-[12px] font-semibold" data-testid="crop-done">
        Done (Esc)
      </button>
    </div>
  );
}
