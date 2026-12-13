import fs from 'node:fs';
import path from 'node:path';
import { nanoid } from 'nanoid';
import { config } from '../config';
import { db } from '../db';
import { ffmpegPath, probe, run } from '../media/ffmpeg';
import { renderMgClip } from './mg';
import { encoderArgs, videoEncoder } from '../media/encoder';
import { mediaPath } from '../media/paths';
import { mediaUrl } from '../swipe/repo';
import type { JobCtx } from '../jobs';
import { buildAss, buildSrt } from '../../shared/captions';
import { BLEND_IMPL, OVERLAY_LANES, spillType, clipEnd, cropOf, edlDuration, flowClip, isCropped, normaliseEdl, pictureFit, rampInverseExpr, spd, spdAt, srcAt, type Clip, type Edl } from '../../shared/edl';
import { correctionToFfmpeg, LOOKS, type LookPreset } from '../../shared/audio';
import { blinkRanges, outlineBox, outlineWidth, POP_EXPR, type Fx, type Region } from '../../shared/fx';
import { burnChannelExpr, LEAK_H, LEAK_W, leakChannelExpr, pixelBlock, STROBE_HZ, VFX_BLUR, VFX_MIXED, vfxEnv, vfxEnvExpr, VHS_LINES, type VfxKind } from '../../shared/vfx';
import { trackExpr, trackPresence, unionBox, type Track } from '../../shared/track';
import { animated, baseValue, colorAnimated, colorAt, hasTransform, hslAt, propExpr, snapAnimated, toneAnimated, toneTableAt, vignetteAnimated } from '../../shared/anim';
import { audioWindow, curveAt, curveExpr, customDef, dipColor, easeExpr, easeP, GLITCH_BANDS, GLITCH_HZ, glitchShiftExpr, isDip, layerWindow, RGB_MAX, TRANS_BLUR, transOf, type Trans } from '../../shared/transitions';
import type { Curve, TransSide } from '../../shared/fx';
import { bake3d, cube3d, HALD_LEVEL, HALD_N, haldBytes, parseCube, type CubeLut } from '../../shared/lut';
import { gradeOf, needs3d } from '../../shared/grade';
import { matteAt, matteHasProtect, matteOn, matteSize, matteTracked, pgm, rasterMatte } from '../../shared/matte';
import { colorAffine, cube1d, cubeFromTable, toneNeutral, VIGNETTE_DEFAULT, isNeutral, mixerPass, mixerPasses, vignetteOn, vignetteRadii, type Affine, type ColorAdjust, type Vignette } from '../../shared/color';

const IMAGE = /\.(png|jpe?g|webp)$/i;

/** Speed change for audio, keeping pitch (atempo takes 0.5–2 per stage, so chain stages). */
export function atempo(speed: number): string[] {
  if (Math.abs(speed - 1) < 1e-3) return [];
  const out: string[] = [];
  let s = speed;
  while (s > 2) {
    out.push('atempo=2');
    s /= 2;
  }
  while (s < 0.5) {
    out.push('atempo=0.5');
    s /= 0.5;
  }
  out.push(`atempo=${s.toFixed(4)}`);
  return out;
}
const f3 = (n: number) => n.toFixed(3);

/** Build the ffmpeg arguments for an EDL. Exported for tests. */
/**
 * The YUV→RGB matrix a source's colours were made with, the way the browser reads it in the preview: the file's
 * own tag, or BT.709 for HD and BT.601 for SD when it doesn't say.
 */
export function sourceMatrix(p: { height: number; colorSpace: string | null } | undefined): 'bt709' | 'bt601' {
  if (!p) return 'bt601';
  if (p.colorSpace === 'bt709') return 'bt709';
  if (p.colorSpace && /^(bt470bg|smpte170m|bt601)/.test(p.colorSpace)) return 'bt601';
  return p.height >= 720 ? 'bt709' : 'bt601';
}

export function buildRender(e: Edl, opts: { assName: string; fontsDir: string; encoder: string[]; out: string; dims?: Map<string, { w: number; h: number }>; matrix?: Map<string, 'bt709' | 'bt601'>; mgFiles?: Map<string, string> }) {
  /** Extra files the graph reads (curve LUTs, colour keyframe commands), written next to it. */
  const files: Record<string, string | Uint8Array> = {};
  let fileN = 0;
  const W = e.width;
  const H = e.height;
  const D = edlDuration(e);
  const hidden = new Set(e.lanes.filter((l) => l.hidden).map((l) => l.id));
  const mutedLanes = new Set(e.lanes.filter((l) => l.muted).map((l) => l.id));
  const inputs: string[] = [];
  const graph: string[] = [];
  let n = 0;
  const addInput = (c: Clip, kind: 'v' | 'a', win?: { pre: number; post: number }) => {
    const file = mediaPath(c.src!);
    const pre = win?.pre ?? 0;
    const post = win?.post ?? 0;
    if (kind === 'v' && IMAGE.test(file)) inputs.push('-loop', '1', '-framerate', '30', '-t', f3(c.duration + pre + post), '-i', file);
    else {
      // Transitions need a little source before the in point / after the out point (held frames where there is none).
      const from = srcFrom(c, pre);
      inputs.push('-ss', f3(from), '-t', f3(srcAt(c, clipEnd(c) + post) - from), '-i', file);
    }
    return n++;
  };

  /** Where a clip's input starts in its source (a little before the in point for transitions, never before 0). */
  const srcFrom = (c: Clip, pre: number) => Math.max(0, srcAt(c, c.start - pre));
  /** Input time (seconds since the input's first frame) → chain time (0 = c.start - pre), following speed / ramp. */
  const retime = (c: Clip, pre: number, inT: string) => {
    const off = srcFrom(c, pre) - (c.in ?? 0); // source seconds from the in point at the input's first frame
    const x = `(${inT}+${off.toFixed(6)})`;
    return c.ramp?.length ? `(${rampInverseExpr(c.ramp, x)}+${pre.toFixed(6)})` : `(${x}/${(c.speed ?? 1).toFixed(6)}+${pre.toFixed(6)})`;
  };

  graph.push(`color=c=black:s=${W}x${H}:r=30:d=${f3(D)},format=yuv420p[base]`);
  let last = 'base';
  const v2 = e.clips.filter((c) => c.lane === 'V2' && c.src && !hidden.has('V2')).sort((a, b) => a.start - b.start);
  const v2Active = v2.map((c) => `between(t,${f3(c.start)},${f3(clipEnd(c))})`).join('+') || '0';
  const pip = e.mode === 'pip' && v2.length > 0;

  /** Smoothstep progress of a transition centred on `cut`, in timeline time t. */
  const pE = (cut: number, d: number) => `min(1,max(0,(t-${f3(cut - d / 2)})/${f3(d)}))`;
  const smoothE = (x: string) => `(${x})*(${x})*(3-2*(${x}))`;

  /**
   * Colour filters for a clip (or adjustment layer): the colour transform (keyframed ones get a sendcmd file that
   * updates two mixer passes 15× a second), then curves through a 1D LUT. `o` = chain time of the clip start.
   */
  const colorFilters = (c: Clip, o: number, tag: string, enable: string, out: string[], span: number) => {
    const gr = gradeOf(c);
    const base = gr.color ?? {};
    const curves = gr.curves;
    const en = enable ? `:enable='${enable}'` : '';
    if (colorAnimated(c)) {
      const step = 1 / 15;
      const lines: string[] = [];
      const pass = (x: Affine) => {
        const big = Math.max(...x.m.map(Math.abs), ...x.o.map(Math.abs));
        const k = Math.max(1, Math.min(2, big / 2));
        return { a: { m: x.m.map((v) => v / k), o: x.o.map((v) => v / k) }, k };
      };
      const cmds = (x: Affine) => {
        const { a, k } = pass(x);
        const names = ['r', 'g', 'b'];
        const parts: string[] = [];
        names.forEach((o2, r) => {
          parts.push(`colorchannelmixer@${tag}a ${o2}r ${a.m[r * 3].toFixed(4)}`, `colorchannelmixer@${tag}a ${o2}g ${a.m[r * 3 + 1].toFixed(4)}`, `colorchannelmixer@${tag}a ${o2}b ${a.m[r * 3 + 2].toFixed(4)}`, `colorchannelmixer@${tag}a ${o2}a ${a.o[r].toFixed(4)}`);
          parts.push(`colorchannelmixer@${tag}b ${o2}${o2} ${k.toFixed(4)}`);
        });
        return parts.join(', ');
      };
      for (let t = 0; t <= c.duration + step / 2; t += step) lines.push(`${f3(o + t)} [enter] ${cmds(colorAffine(colorAt(c, Math.min(t, c.duration))))};`);
      const name = `color_${fileN++}.cmd`;
      files[name] = lines.join('\n') + '\n';
      const first = pass(colorAffine(colorAt(c, 0)));
      out.push('format=rgba', `sendcmd=f=${name}`, mixerPass(first.a, `${tag}a`) + en, `colorchannelmixer@${tag}b=rr=${first.k.toFixed(4)}:gg=${first.k.toFixed(4)}:bb=${first.k.toFixed(4)}${en}`);
    } else if (!isNeutral(base)) out.push('format=rgba', ...mixerPasses(colorAffine(base)).map((x) => mixerPass(x) + en));
    if (toneAnimated(c)) {
      // Keyframed wheels / curves: a tone table every 1/10 s (identical ones shared), switched with timed commands
      const step = 0.1;
      const byContent = new Map<string, string>();
      const lines: string[] = [];
      let firstName = '';
      for (let t = 0; t <= c.duration + step / 2; t += step) {
        const content = cubeFromTable(toneTableAt(c, Math.min(t, c.duration)));
        let name = byContent.get(content);
        if (!name) {
          name = `tone_${fileN++}.cube`;
          files[name] = content;
          byContent.set(content, name);
        }
        if (!firstName) firstName = name;
        if (!lines.length || !lines[lines.length - 1].endsWith(` ${name};`)) lines.push(`${f3(o + t)} [enter] lut1d@${tag}t file ${name};`);
      }
      const cmd = `tone_${fileN++}.cmd`;
      files[cmd] = lines.join('\n') + '\n';
      out.push('format=rgba', `sendcmd=f=${cmd}`, `lut1d@${tag}t=file=${firstName}:interp=linear${en}`);
    } else if (!toneNeutral(curves, gr.wheels)) {
      const name = `curves_${fileN++}.cube`;
      files[name] = cube1d(curves ?? {}, gr.wheels);
      out.push('format=rgba', `lut1d=file=${name}:interp=linear${en}`);
    }
    // HSL bands + imported LUT, baked into one 3D table (same table the preview uses)
    const hslAnim = snapAnimated(c, 'hsl');
    if (needs3d(gr) || hslAnim) {
      let cube: CubeLut | null = null;
      if (gr.lut?.src) {
        try {
          cube = parseCube(fs.readFileSync(mediaPath(gr.lut.src), 'utf8'));
        } catch {
          cube = null; // missing/broken LUT file: HSL still applies
        }
      }
      if (!hslAnim) {
        const name = `lut3d_${fileN++}.cube`;
        files[name] = cube3d(bake3d({ hsl: gr.hsl, lut: cube, intensity: gr.lut?.intensity ?? 1 }));
        out.push('format=rgba', `lut3d=file=${name}:interp=trilinear${en}`);
      } else {
        // Keyframed HSL: a Hald CLUT per 1/10 s, streamed as a second input to haldclut (25³ like the preview)
        const frames = Math.ceil(span / 0.1) + 2;
        const one = HALD_LEVEL ** 3 * HALD_LEVEL ** 3 * 3;
        const buf = new Uint8Array(frames * one);
        for (let i = 0; i < frames; i++) {
          const rel = Math.max(0, Math.min(c.duration, i * 0.1 - o));
          buf.set(haldBytes(bake3d({ hsl: hslAt(c, rel), lut: cube, intensity: gr.lut?.intensity ?? 1 }, HALD_N)), i * one);
        }
        const name = `hald_${fileN++}.rgb`;
        files[name] = buf;
        const side = HALD_LEVEL ** 3;
        inputs.push('-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${side}x${side}`, '-framerate', '10', '-i', name);
        const m = n++;
        graph.push(`${out.join(',')}[${tag}ha]`);
        graph.push(`[${m}:v]format=rgb24[${tag}hc]`);
        out.length = 0;
        out.push(`[${tag}ha][${tag}hc]haldclut=interp=trilinear:shortest=0:repeatlast=1${en}`);
      }
    }
  };
  /** A vignette mask that follows keyframes (rendered small each frame, scaled up). `o` = chain time of the clip start. */
  const vignetteMaskAnimated = (c: Clip, o: number, w: number, h: number, total: number, label: string) => {
    const mw = 480;
    const mh = Math.max(2, Math.round((mw * h) / w / 2) * 2);
    const A = propExpr(c, 'vig_amount', (v) => v, o, 'T');
    const size = propExpr(c, 'vig_size', (v) => v, o, 'T');
    const soft = propExpr(c, 'vig_softness', (v) => v, o, 'T');
    const r0 = `max(0,(${size})-(${soft})*0.6)`;
    const r1 = `max(${r0}+0.02,(${size})+(${soft})*0.6)`;
    const sm = `clip((hypot((X-W/2)/(W/2),(Y-H/2)/(H/2))-${r0})/(${r1}-${r0}),0,1)`;
    const col = `if(gt(${A},0),0,255)`;
    return `color=c=black:s=${mw}x${mh}:r=30:d=${f3(total)},format=rgba,geq=r='${col}':g='${col}':b='${col}':a='255*abs(${A})*${sm}*${sm}*(3-2*${sm})',scale=${w}:${h}[${label}]`;
  };
  /** A still vignette mask (rendered once, then repeated) of w×h. */
  const vignetteMask = (v: Vignette, w: number, h: number, label: string) => {
    const { r0, r1 } = vignetteRadii(v);
    const c = v.amount > 0 ? 0 : 255;
    const s = `clip((hypot((X-W/2)/(W/2),(Y-H/2)/(H/2))-${r0.toFixed(4)})/${(r1 - r0).toFixed(4)},0,1)`;
    return `color=c=black:s=${w}x${h}:r=30:d=1,format=rgba,geq=r=${c}:g=${c}:b=${c}:a='255*${Math.abs(v.amount).toFixed(4)}*${s}*${s}*(3-2*${s})',trim=end_frame=1,loop=loop=-1:size=1:start=0,setpts=N/30/TB[${label}]`;
  };

  /** Picture chain for one clip; returns the overlay position options (or '' for a plain full-frame layer). */
  const videoChain = (c: Clip, k: number, label: string) => {
    const w = layerWindow(e, c);
    const p = c.punchIn && c.punchIn > 1 ? c.punchIn : 1;
    const tin = w.pre ? w.tin : null; // overlap transition into this clip
    const tout = w.post ? w.tout : null; // overlap transition out of it (push moves it away)
    // custom transitions shape the clip even across a hard cut (e.g. settling after a flash)
    const cIn = customDef(w.tin) ? w.tin : null;
    const cOut = customDef(w.tout) ? w.tout : null;
    const cropped = isCropped(c);
    const moved = hasTransform(c) || !!tin || !!tout || !!cIn || !!cOut || cropped || !!c.key || matteOn(c.matte);
    const o = w.pre; // chain time 0 = c.start - pre
    // Source runs out before the in point (transition pre-roll at the very start): hold the first frame.
    const hold = IMAGE.test(c.src!) ? 0 : Math.max(0, w.pre - (c.in ?? 0) / spdAt(c, 0));
    // Cover the frame. Transformed layers keep their whole picture (scaled down you see all of it, like the preview).
    // Timing: input time → timeline (speed or ramp), so slow parts repeat frames and fast parts drop them.
    const plain = !c.ramp?.length && (c.speed ?? 1) === 1;
    const f = [
      // (minus the held part: tpad below adds it back in front)
      `[${k}:v]setpts=${IMAGE.test(c.src!) || plain ? 'PTS-STARTPTS' : `'(${retime(c, w.pre, '(T-STARTT)')}-${f3(hold)})/TB'`}`,
      'fps=30',
    ];
    // Work in BT.601 YUV inside the graph (ffmpeg's default); HD sources made in BT.709 are converted first, so
    // colours (grades, keys) match what the preview shows. The output is converted to BT.709 and tagged at the end.
    if (!IMAGE.test(c.src!) && opts.matrix?.get(c.src!) === 'bt709') f.push('scale=in_color_matrix=bt709:out_color_matrix=bt601');
    if (!IMAGE.test(c.src!) && (hold > 0 || w.post > 0)) f.push(`tpad=start_mode=clone:start_duration=${f3(hold)}:stop_mode=clone:stop_duration=${f3(w.post)}`);
    if (cropped) {
      const cp = cropOf(c);
      f.push(`crop=w='iw*${(1 - cp.l - cp.r).toFixed(5)}':h='ih*${(1 - cp.t - cp.b).toFixed(5)}':x='iw*${cp.l.toFixed(5)}':y='ih*${cp.t.toFixed(5)}'`);
    }
    // Cropped pictures fit inside the frame; others cover it (see pictureFit). With a vignette on a moved layer,
    // scale to the exact size so the vignette mask fits it.
    const sd = opts.dims?.get(c.src!);
    const vigAnim = vignetteAnimated(c);
    const vig = vignetteOn(c.vignette) || vigAnim ? (c.vignette ?? VIGNETTE_DEFAULT) : null;
    const exact = moved && vig && sd ? pictureFit(c, sd.w, sd.h, W, H) : null;
    const PW = exact ? Math.max(2, Math.round(exact.w / 2) * 2) : W;
    const PH = exact ? Math.max(2, Math.round(exact.h / 2) * 2) : H;
    if (exact) f.push(`scale=${PW}:${PH}`, 'setsar=1');
    else f.push(`scale=${Math.ceil(W * p)}:${Math.ceil(H * p)}:force_original_aspect_ratio=${cropped ? 'decrease' : 'increase'}`, ...(moved ? ['scale=trunc(iw/2)*2:trunc(ih/2)*2'] : [`crop=${W}:${H}`]), 'setsar=1');
    if (c.correction) {
      const cc = correctionToFfmpeg(c.correction);
      if (cc) f.push(cc);
    }
    const look = c.look ? LOOKS[c.look as LookPreset]?.ffmpeg : '';
    if (look) f.push(look);
    // Colour (static, or keyframed via timed commands), curves, vignette
    colorFilters(c, o, `c${k}`, '', f, o + c.duration + w.post);
    if (vig && (!moved || exact)) {
      graph.push(`${f.join(',')}[vg${k}a]`);
      graph.push(vigAnim ? vignetteMaskAnimated(c, o, PW, PH, o + c.duration + w.post + 0.5, `vg${k}m`) : vignetteMask(vig, PW, PH, `vg${k}m`));
      f.length = 0;
      f.push(`[vg${k}a][vg${k}m]overlay=0:0:format=auto:shortest=1`);
    }
    if (!moved) {
      f.push('format=yuv420p', `setpts=PTS+${f3(c.start)}/TB[${label}]`);
      graph.push(f.join(','));
      return '';
    }
    // Transform: opacity → fades → transition alpha/wipe → rotation → scale (chain time), then position in the overlay (timeline time).
    f.push('format=rgba');
    // Green / blue screen: the key colour becomes see-through (same maths as the preview's shader), spill pulled down
    if (c.key) {
      f.push(`colorkey=${c.key.color.replace('#', '0x')}:${c.key.similarity.toFixed(4)}:${c.key.smooth.toFixed(4)}`);
      const st = spillType(c.key.color);
      if (st && c.key.spill > 0.001) f.push(`despill=type=${st}:mix=0.5:expand=0:${st}=${(-c.key.spill).toFixed(4)}`);
    }
    // Garbage matte: alpha = keep × screen(protect, key alpha), masks from the shared rasteriser (matte.ts)
    if (matteOn(c.matte)) {
      const m = c.matte!;
      const cp = cropOf(c);
      const sd = opts.dims?.get(c.src!);
      const aspect = sd ? (sd.w * (1 - cp.l - cp.r)) / (sd.h * (1 - cp.t - cp.b)) : W / H;
      const { w: mw, h: mh } = matteSize(aspect);
      const tracked = matteTracked(m);
      // a still mask, or (shapes that follow something) one mask per frame of the chain (chain time 0 = c.start - o)
      const nFrames = tracked ? Math.ceil((o + c.duration + w.post) * 30) + 1 : 1;
      const frames = Array.from({ length: nFrames }, (_, i) => rasterMatte(tracked ? matteAt(m, i / 30 - o) : m, cp, mw, mh));
      const sigma = (m.feather * mw).toFixed(2);
      const L = `mt${k}`;
      const maskIn = (pick: (r: ReturnType<typeof rasterMatte>) => Uint8Array, tag: string) => {
        const base = `matte_${fileN++}_${tag}`;
        if (tracked) {
          frames.forEach((r, i) => (files[`${base}_${String(i).padStart(5, '0')}.pgm`] = pgm(pick(r), mw, mh)));
          inputs.push('-framerate', '30', '-start_number', '0', '-i', `${base}_%05d.pgm`);
        } else {
          files[`${base}.pgm`] = pgm(pick(frames[0]), mw, mh);
          inputs.push('-loop', '1', '-framerate', '30', '-t', f3(o + c.duration + w.post + 1), '-i', `${base}.pgm`);
        }
        const ix = n++;
        graph.push(`[${ix}:v]format=gray${m.feather > 0.0005 ? `,gblur=sigma=${sigma}` : ''}[${L}${tag}0]`);
        return `${L}${tag}0`;
      };
      graph.push(`${f.join(',')}[${L}c]`);
      graph.push(`[${L}c]split[${L}col][${L}x]`);
      graph.push(`[${L}x]alphaextract[${L}ka]`);
      let alpha = `${L}ka`;
      if (matteHasProtect(m)) {
        const P0 = maskIn((r) => r.protect, 'p');
        graph.push(`[${P0}][${alpha}]scale2ref[${L}P][${L}ka1]`);
        graph.push(`[${L}ka1][${L}P]blend=all_mode=screen[${L}s]`);
        alpha = `${L}s`;
      }
      const K0 = maskIn((r) => r.keep, 'k');
      graph.push(`[${K0}][${alpha}]scale2ref[${L}K][${L}a2]`);
      graph.push(`[${L}a2][${L}K]blend=all_mode=multiply[${L}A]`);
      graph.push(`[${L}col][${L}A]alphamerge[${L}m]`);
      f.length = 0;
      f.push(`[${L}m]format=rgba`);
    }
    if (animated(c, 'opacity')) f.push(`geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='alpha(X,Y)*max(0,min(1,${propExpr(c, 'opacity', (v) => v, o, 'T')}))'`);
    else if (baseValue(c, 'opacity') < 1) f.push(`colorchannelmixer=aa=${baseValue(c, 'opacity').toFixed(3)}`);
    if (c.fadeIn) f.push(`fade=t=in:st=${f3(o)}:d=${f3(c.fadeIn)}:alpha=1`);
    if (c.fadeOut) f.push(`fade=t=out:st=${f3(o + Math.max(0, c.duration - c.fadeOut))}:d=${f3(c.fadeOut)}:alpha=1`);
    // Custom transitions: each side's curves over its window (chain time)
    const sides: { tr: Trans; s: TransSide; a: number }[] = [];
    if (cIn) sides.push({ tr: cIn, s: cIn.def!.in, a: o - cIn.duration / 2 });
    if (cOut) sides.push({ tr: cOut, s: cOut.def!.out, a: o + c.duration - cOut.duration / 2 });
    const cv = (sd: (typeof sides)[number], k: Curve, v: 'T' | 't') => curveExpr(k, easeExpr(`(${v}-${f3(sd.a)})/${f3(sd.tr.duration)}`, sd.tr.def!.ease));
    const win = (sd: (typeof sides)[number]) => `between(t,${f3(Math.max(0, sd.a))},${f3(sd.a + sd.tr.duration)})`;
    for (const sd of sides) {
      const parts: string[] = [];
      if (sd.s.alpha) parts.push(`clip(${cv(sd, sd.s.alpha, 'T')},0,1)`);
      if (sd.s.wipe) {
        const fr = `clip(${cv(sd, sd.s.wipe.keys, 'T')},0,1)`;
        const d = sd.s.wipe.dir;
        parts.push(d === 'left' ? `gte(X,W*(1-${fr}))` : d === 'right' ? `lte(X,W*${fr})` : d === 'up' ? `gte(Y,H*(1-${fr}))` : `lte(Y,H*${fr})`);
      }
      // iris: a circle from the centre, radius as a fraction of the half-diagonal
      if (sd.s.iris) parts.push(`lte(hypot(X-W/2,Y-H/2),max(0,${cv(sd, sd.s.iris, 'T')})*hypot(W/2,H/2))`);
      if (parts.length) f.push(`geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='alpha(X,Y)*${parts.join('*')}':enable='${win(sd)}'`);
    }
    // Glitch: the picture in GLITCH_BANDS strips, each overlaid with its own sideways shift (computed per frame,
    // the same formula as the preview's shader), only inside the window.
    for (const [si, sd] of sides.entries()) {
      if (!sd.s.glitch) continue;
      const A = `clip(${cv(sd, sd.s.glitch, 't')},0,1)`;
      const K = `floor((t-${f3(sd.a)})*${GLITCH_HZ}+0.000001)`;
      const L = `gl${k}_${si}`;
      graph.push(`${f.join(',')}[${L}in]`);
      graph.push(`[${L}in]split=${GLITCH_BANDS + 1}[${L}b0]${Array.from({ length: GLITCH_BANDS }, (_, b) => `[${L}s${b}]`).join('')}`);
      let base = `${L}b0`;
      for (let b = 0; b < GLITCH_BANDS; b++) {
        const y0 = `floor(ih*${b}/${GLITCH_BANDS})`;
        graph.push(`[${L}s${b}]crop=w=iw:h='floor(ih*${b + 1}/${GLITCH_BANDS})-${y0}':x=0:y='${y0}'[${L}c${b}]`);
        const out = b === GLITCH_BANDS - 1 ? `${L}out` : `${L}b${b + 1}`;
        graph.push(`[${base}][${L}c${b}]overlay=x='${glitchShiftExpr(A, K, 'main_w', String(b))}':y='floor(main_h*${b}/${GLITCH_BANDS})':eval=frame:format=rgb:enable='${win(sd)}'[${out}]`);
        base = out;
      }
      f.length = 0;
      f.push(`[${base}]format=rgba`);
    }
    // RGB split: red slides left, blue right, by the curve (frame by frame via timed commands)
    const rgbSides = sides.filter((sd) => sd.s.rgb);
    if (rgbSides.length) {
      const lines: string[] = [];
      for (const sd of rgbSides) {
        const d = sd.tr.duration;
        for (let q = 0; q <= Math.ceil(d * 30); q++) {
          const ct = sd.a + q / 30;
          if (ct < 0) continue;
          const v = Math.round(Math.max(0, Math.min(1, curveAt(sd.s.rgb!, easeP(q / 30 / d, sd.tr.def!.ease)))) * RGB_MAX * W);
          lines.push(`${f3(ct)} [enter] rgbashift@rg${k} rh ${-v}, [enter] rgbashift@rg${k} bh ${v};`);
        }
        lines.push(`${f3(sd.a + d + 0.02)} [enter] rgbashift@rg${k} rh 0, [enter] rgbashift@rg${k} bh 0;`);
      }
      const name = `trgb_${fileN++}.cmd`;
      files[name] = lines.sort((x, y) => parseFloat(x) - parseFloat(y)).join('\n') + '\n';
      f.push(`sendcmd=f=${name}`, `rgbashift@rg${k}=rh=0:bh=0:edge=smear:enable='${rgbSides.map(win).join('+')}'`);
    }
    const blurSides = sides.filter((sd) => sd.s.blur);
    if (blurSides.length) {
      // One Gaussian blur whose strength follows the curve frame by frame (timed commands), only inside the windows
      const lines: string[] = [];
      for (const sd of blurSides) {
        const d = sd.tr.duration;
        for (let q = 0; q <= Math.ceil(d * 30); q++) {
          const ct = sd.a + q / 30;
          if (ct < 0) continue;
          const b = Math.max(0, Math.min(1, curveAt(sd.s.blur!, easeP(q / 30 / d, sd.tr.def!.ease))));
          const sg = (b * TRANS_BLUR * W).toFixed(2);
          // set both directions: changing only `sigma` at run time leaves the vertical pass at its old value
          lines.push(`${f3(ct)} [enter] gblur@tb${k} sigma ${sg}, [enter] gblur@tb${k} sigmaV ${sg};`);
        }
        lines.push(`${f3(sd.a + d + 0.02)} [enter] gblur@tb${k} sigma 0, [enter] gblur@tb${k} sigmaV 0;`);
      }
      const name = `tblur_${fileN++}.cmd`;
      files[name] = lines.sort((x, y) => parseFloat(x) - parseFloat(y)).join('\n') + '\n';
      f.push(`sendcmd=f=${name}`, `gblur@tb${k}=sigma=0:enable='${blurSides.map(win).join('+')}'`);
    }
    const rotC = sides.filter((sd) => sd.s.rotation).map((sd) => `+${cv(sd, sd.s.rotation!, 't')}`).join('');
    const scaleC = sides.filter((sd) => sd.s.scale).map((sd) => `*max(0.01,${cv(sd, sd.s.scale!, 't')})`).join('');
    if (tin?.type === 'dissolve') f.push(`fade=t=in:st=0:d=${f3(tin.duration)}:alpha=1`);
    if (tin?.type === 'zoom-in') f.push(`fade=t=in:st=0:d=${f3(tin.duration / 1.6)}:alpha=1`);
    if (tin?.type === 'wipe-left' || tin?.type === 'wipe-right') {
      const frac = `min(1,T/${f3(tin.duration)})`;
      const keep = tin.type === 'wipe-left' ? `gte(X,W*(1-${frac}))` : `lte(X,W*${frac})`;
      f.push(`geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='alpha(X,Y)*${keep}':enable='lt(t,${f3(tin.duration)})'`);
    }
    if (animated(c, 'rotation') || baseValue(c, 'rotation') !== 0 || rotC) f.push(`rotate=a='(${propExpr(c, 'rotation', (v) => v, o)}${rotC})*PI/180':c=0x00000000:ow='hypot(iw,ih)':oh=ow`);
    const zoomE = tin?.type === 'zoom-in' ? `*(1.25-0.25*${smoothE(`min(1,t/${f3(tin.duration)})`)})` : '';
    if (animated(c, 'scale') || baseValue(c, 'scale') !== 1 || zoomE || scaleC) {
      const sE = `max(0.01,${propExpr(c, 'scale', (v) => v, o)}${zoomE}${scaleC})`;
      f.push(`scale=w='max(2,trunc(iw*${sE}/2)*2)':h='max(2,trunc(ih*${sE}/2)*2)':eval=frame`);
    }
    f.push(`setpts=PTS+${f3(c.start - o)}/TB[${label}]`);
    graph.push(f.join(','));
    // Slides / pushes move the layer by a fraction of the frame
    let dx = '';
    let dy = '';
    if (tin) {
      const inv = `(1-${smoothE(pE(c.start, tin.duration))})`;
      if (tin.type === 'slide-left' || tin.type === 'push-left') dx = `+${W}*${inv}`;
      if (tin.type === 'slide-right' || tin.type === 'push-right') dx = `-${W}*${inv}`;
      if (tin.type === 'slide-up') dy = `+${H}*${inv}`;
      if (tin.type === 'slide-down') dy = `-${H}*${inv}`;
    }
    if (tout) {
      const ee = smoothE(pE(clipEnd(c), tout.duration));
      if (tout.type === 'push-left') dx += `-${W}*${ee}`;
      if (tout.type === 'push-right') dx += `+${W}*${ee}`;
    }
    // custom transitions move the layer too (timeline time)
    for (const sd of sides) {
      const pe = (k: Curve) => curveExpr(k, easeExpr(`(t-${f3(c.start - o + sd.a)})/${f3(sd.tr.duration)}`, sd.tr.def!.ease));
      if (sd.s.x) dx += `+${W}*(${pe(sd.s.x)})`;
      if (sd.s.y) dy += `+${H}*(${pe(sd.s.y)})`;
    }
    const xE = propExpr(c, 'x', (v) => v * W, c.start);
    const yE = propExpr(c, 'y', (v) => v * H, c.start);
    return `:x='(W-overlay_w)/2+${xE}${dx}':y='(H-overlay_h)/2+${yE}${dy}':eval=frame`;
  };
  /** Dip-to-colour layers for the cuts on a lane. */
  const dips = (clips: Clip[]) => {
    for (const c of clips) {
      const tin = transOf(e, c);
      const fl = customDef(tin)?.flash;
      if (tin && fl) {
        // a custom transition's colour flash: a colour layer with its alpha curve
        const d = tin.duration;
        const lbl = `fls${c.id.replace(/[^a-z0-9]/gi, '')}`;
        const A = curveExpr(fl.keys, easeExpr(`T/${f3(d)}`, tin.def!.ease));
        graph.push(
          `color=c=${fl.color.replace('#', '0x')}:s=16x16:r=30:d=${f3(d)},format=rgba,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='255*clip(${A},0,1)',scale=${W}:${H},setpts=PTS+${f3(Math.max(0, c.start - d / 2))}/TB[${lbl}]`,
        );
        graph.push(`[${last}][${lbl}]overlay=eof_action=pass:enable='between(t,${f3(c.start - d / 2)},${f3(c.start + d / 2)})'[${lbl}o]`);
        last = `${lbl}o`;
      }
      if (!tin || !isDip(tin.type)) continue;
      const d = tin.duration;
      const lbl = `dip${c.id.replace(/[^a-z0-9]/gi, '')}`;
      graph.push(
        `color=c=${dipColor(tin.type).replace('#', '0x')}:s=${W}x${H}:r=30:d=${f3(d)},format=rgba,fade=t=in:st=0:d=${f3(d / 2)}:alpha=1,fade=t=out:st=${f3(d / 2)}:d=${f3(d / 2)}:alpha=1,setpts=PTS+${f3(Math.max(0, c.start - d / 2))}/TB[${lbl}]`,
      );
      graph.push(`[${last}][${lbl}]overlay=eof_action=pass:enable='between(t,${f3(c.start - d / 2)},${f3(c.start + d / 2)})'[${lbl}o]`);
      last = `${lbl}o`;
    }
  };
  const enableOf = (c: Clip) => {
    const w = layerWindow(e, c);
    return `between(t,${f3(w.from)},${f3(w.to)})`;
  };

  /** Put a picture layer over the picture so far: a plain overlay, or a blend mode (overlays: screen, multiply, …). */
  const graphOverlay = (c: Clip, lbl: string, pos: string, k: number) => {
    const mode = c.blend && c.blend !== 'normal' ? BLEND_IMPL[c.blend] : null;
    if (!mode) graph.push(`[${last}][${lbl}]overlay=eof_action=pass${pos}:enable='${enableOf(c)}'[o${k}]`);
    else {
      // the layer on a background that does nothing in this mode, then blended over the picture
      graph.push(`color=c=${mode.neutral}:s=${W}x${H}:r=30:d=${f3(D)},format=rgba[nb${k}]`);
      graph.push(`[nb${k}][${lbl}]overlay=eof_action=pass${pos}:enable='${enableOf(c)}',format=gbrp[bl${k}]`);
      graph.push(`[${last}]format=gbrp[bm${k}]`);
      graph.push(`[bm${k}][bl${k}]blend=all_mode=${mode.ffmpeg}:enable='${enableOf(c)}',format=yuv420p[o${k}]`);
    }
    last = `o${k}`;
  };
  const v1 = e.clips.filter((c) => c.lane === 'V1' && c.src && !hidden.has('V1')).sort((a, b) => a.start - b.start);
  const pipJobs: { label: string; c: Clip }[] = [];
  for (const c0 of v1) {
    const c = flowClip(c0); // smooth slow-mo proxy when there is one
    const k = addInput(c, 'v', layerWindow(e, c));
    const lbl = `v${k}`;
    const pos = videoChain(c, k, pip ? `${lbl}pre` : lbl);
    if (pip) {
      graph.push(`[${lbl}pre]split[${lbl}][${lbl}p]`);
      pipJobs.push({ label: `${lbl}p`, c });
    }
    graphOverlay(c, lbl, pos, k);
  }
  dips(v1);
  for (const c0 of v2) {
    const c = flowClip(c0);
    const k = addInput(c, 'v', layerWindow(e, c));
    const pos = videoChain(c, k, `v${k}`);
    graphOverlay(c, `v${k}`, pos, k);
  }
  dips(v2);
  // Overlay tracks (O1 below O2 below O3), the same way as b-roll
  for (const lane of OVERLAY_LANES) {
    if (hidden.has(lane)) continue;
    const list = e.clips.filter((c) => c.lane === lane && c.src).sort((a, b) => a.start - b.start);
    for (const c0 of list) {
      const c = flowClip(c0);
      const k = addInput(c, 'v', layerWindow(e, c));
      const pos = videoChain(c, k, `v${k}`);
      graphOverlay(c, `v${k}`, pos, k);
    }
    dips(list);
  }
  // Adjustment layers (X1): recolour the picture underneath while they're on the timeline
  if (!hidden.has('X1')) {
    for (const [i, c] of e.clips.filter((x) => x.lane === 'X1' && x.fx?.type === 'adjust').entries()) {
      const fx = c.fx as { color: ColorAdjust; vignette?: Vignette };
      const en = `between(t,${f3(c.start)},${f3(clipEnd(c))})`;
      const cf: string[] = [`[${last}]null`];
      colorFilters(c, c.start, `adj${i}`, en, cf, clipEnd(c));
      if (cf.length > 1 || cf[0] !== `[${last}]null`) {
        graph.push(`${cf.join(',')},format=yuv420p[adj${i}]`);
        last = `adj${i}`;
      }
      if (vignetteOn(fx.vignette) || vignetteAnimated(c)) {
        graph.push(vignetteAnimated(c) ? vignetteMaskAnimated(c, c.start, W, H, D + 0.5, `adjv${i}m`) : vignetteMask(fx.vignette!, W, H, `adjv${i}m`));
        graph.push(`[${last}][adjv${i}m]overlay=0:0:format=auto:shortest=1:enable='${en}'[adjv${i}]`);
        last = `adjv${i}`;
      }
    }
  }
  // Picture effects (X1): glitch, VHS, grain, light leaks, … on the picture underneath while they're on the timeline
  // (vfx.ts). Animated ones change their strength frame by frame, or fade the full effect in and out.
  /** Timed commands for a filter over [a, b): one line per output frame. */
  const cmdFile = (a: number, b: number, line: (t: number) => string) => {
    const lines: string[] = [];
    for (let q = 0; a + q / 30 < b; q++) lines.push(`${f3(a + q / 30)} [enter] ${line(a + q / 30)};`);
    const name = `vfx_${fileN++}.cmd`;
    files[name] = lines.join('\n') + '\n';
    return name;
  };
  /** One effect at a fixed strength `a` from stream `inL` to `outL` (enable = when it's on). */
  const vfxStatic = (kind: VfxKind, a: number, start: number, inL: string, outL: string, en: string) => {
    const rgb = (frac: number) => {
      const v = Math.round(frac * a * RGB_MAX * W);
      return v ? `rgbashift=rh=${-v}:bh=${v}:edge=smear:enable='${en}'` : 'null';
    };
    if (kind === 'glitch') glitchStrips(a.toFixed(4), start, inL, `${outL}g`, en, () => `${rgb(0.6)},format=yuv420p[${outL}]`);
    else if (kind === 'rgb') graph.push(`[${inL}]${rgb(1)},format=yuv420p[${outL}]`);
    else if (kind === 'blur') graph.push(`[${inL}]gblur=sigma=${(a * VFX_BLUR * W).toFixed(2)}:enable='${en}'[${outL}]`);
    else if (kind === 'bw') graph.push(`[${inL}]hue=s=${(1 - a).toFixed(3)}:enable='${en}'[${outL}]`);
    else if (kind === 'invert') {
      const ch = `'val+(maxval-2*val)*${a.toFixed(4)}'`;
      graph.push(`[${inL}]format=rgb24,lutrgb=r=${ch}:g=${ch}:b=${ch}:enable='${en}',format=yuv420p[${outL}]`);
    } else if (kind === 'pixelate') {
      const bs = pixelBlock(a, W);
      graph.push(`[${inL}]split[${outL}a][${outL}b]`);
      graph.push(`[${outL}b]scale=${Math.max(1, Math.round(W / bs))}:${Math.max(1, Math.round(H / bs))}:flags=area,scale=${W}:${H}:flags=neighbor[${outL}p]`);
      graph.push(`[${outL}a][${outL}p]overlay=0:0:enable='${en}'[${outL}]`);
    } else if (kind === 'mirror') {
      graph.push(`[${inL}]split[${outL}a][${outL}b]`);
      graph.push(`[${outL}b]crop=iw/2:ih:0:0,hflip[${outL}m]`);
      graph.push(`[${outL}a][${outL}m]overlay=x=W/2:y=0:enable='${en}'[${outL}]`);
    } else if (kind === 'strobe')
      graph.push(`[${inL}]drawbox=x=0:y=0:w=iw:h=ih:color=white@${(0.7 * a).toFixed(3)}:t=fill:enable='(${en})*lt(mod((t-${f3(start)})*${STROBE_HZ},1),0.5)'[${outL}]`);
    else if (kind === 'grain') graph.push(`[${inL}]noise=alls=${Math.max(1, Math.round(a * 35))}:allf=t+u:enable='${en}'[${outL}]`);
    else if (kind === 'vhs')
      graph.push(
        `[${inL}]${rgb(0.35)},eq=saturation=${(1 - 0.25 * a).toFixed(3)}:contrast=${(1 + 0.1 * a).toFixed(3)}:enable='${en}',gblur=sigma=${((0.6 * W) / 1080).toFixed(2)}:enable='${en}',` +
          `drawgrid=w=iw:h=ih/${VHS_LINES}:t=${Math.max(1, Math.round(H / 1080))}:color=black@${(0.18 * a).toFixed(3)}:enable='${en}',noise=alls=${Math.max(1, Math.round(a * 20))}:allf=t:enable='${en}',format=yuv420p[${outL}]`,
      );
    else graph.push(`[${inL}]null[${outL}]`);
  };
  /** Glitch strips on stream inL with strength expression A; `tail` finishes the chain from the stripped stream. */
  const glitchStrips = (A: string, start: number, inL: string, L: string, en: string, tail: () => string) => {
    const K = `floor((t-${f3(start)})*20+0.000001)`;
    graph.push(`[${inL}]split=${GLITCH_BANDS + 1}[${L}b0]${Array.from({ length: GLITCH_BANDS }, (_, b) => `[${L}s${b}]`).join('')}`);
    let base = `${L}b0`;
    for (let b = 0; b < GLITCH_BANDS; b++) {
      const y0 = `floor(ih*${b}/${GLITCH_BANDS})`;
      graph.push(`[${L}s${b}]crop=w=iw:h='floor(ih*${b + 1}/${GLITCH_BANDS})-${y0}':x=0:y='${y0}'[${L}c${b}]`);
      graph.push(`[${base}][${L}c${b}]overlay=x='${glitchShiftExpr(A, K, 'main_w', String(b))}':y='floor(main_h*${b}/${GLITCH_BANDS})':eval=frame:enable='${en}'[${L}b${b + 1}]`);
      base = `${L}b${b + 1}`;
    }
    graph.push(`[${base}]${tail()}`);
  };
  if (!hidden.has('X1')) {
    for (const [i, c] of e.clips.filter((x) => x.lane === 'X1' && x.fx?.type === 'vfx').entries()) {
      const fx = c.fx as Extract<Fx, { type: 'vfx' }>;
      const a = fx.amount;
      if (a <= 0.001) continue;
      const s0 = c.start;
      const s1 = clipEnd(c);
      const en = `between(t,${f3(s0)},${f3(s1)})`;
      const L = `vfx${i}`;
      const animated = !!fx.anim && fx.anim !== 'steady';
      const envAt = (t: number) => vfxEnv(fx.anim, t - s0, c.duration, fx.rate, fx.phase);
      const E = (v: string) => vfxEnvExpr(fx.anim, `${v}-${f3(s0)}`, c.duration, fx.rate, fx.phase);
      if (fx.kind === 'leak' || fx.kind === 'burn') {
        // glows / blooms rendered small with the shared formula, scaled up (they're soft), screen- or add-blended
        const k = `${a.toFixed(4)}*${E('T')}`;
        const tt = `(T-${f3(s0)})`;
        const pal = fx.palette ?? 'warm';
        const ch = (i: 0 | 1 | 2) => (fx.kind === 'leak' ? leakChannelExpr(pal, i, k, tt) : burnChannelExpr(i, k, tt, c.duration));
        graph.push(`color=c=black:s=${LEAK_W}x${LEAK_H}:r=30:d=${f3(D)},format=rgb24,geq=r='${ch(0)}':g='${ch(1)}':b='${ch(2)}',scale=${W}:${H}:flags=bicubic,format=gbrp[${L}lk]`);
        graph.push(`[${last}]format=gbrp[${L}m]`);
        graph.push(`[${L}m][${L}lk]blend=all_mode=${fx.kind === 'leak' ? 'screen' : 'addition'}:enable='${en}',format=yuv420p[${L}]`);
      } else if (!animated) vfxStatic(fx.kind, a, s0, last, L, en);
      else if (VFX_MIXED.has(fx.kind)) {
        // the full effect on a copy, faded in and out over the picture by the animation
        graph.push(`[${last}]split[${L}a][${L}b]`);
        vfxStatic(fx.kind, a, s0, `${L}b`, `${L}e`, '1');
        const cmd = cmdFile(s0, s1, (t) => `colorchannelmixer@${L}x aa ${envAt(t).toFixed(3)}`);
        graph.push(`[${L}e]format=rgba,sendcmd=f=${cmd},colorchannelmixer@${L}x=aa=0[${L}f]`);
        graph.push(`[${L}a][${L}f]overlay=0:0:enable='${en}',format=yuv420p[${L}]`);
      } else if (fx.kind === 'glitch' || fx.kind === 'rgb') {
        const frac = fx.kind === 'glitch' ? 0.6 : 1;
        const cmd = cmdFile(s0, s1, (t) => {
          const v = Math.round(frac * a * envAt(t) * RGB_MAX * W);
          return `rgbashift@${L}r rh ${-v}, [enter] rgbashift@${L}r bh ${v}`;
        });
        const tail = () => `sendcmd=f=${cmd},rgbashift@${L}r=rh=0:bh=0:edge=smear:enable='${en}',format=yuv420p[${L}]`;
        if (fx.kind === 'glitch') glitchStrips(`(${a.toFixed(4)}*${E('t')})`, s0, last, `${L}g`, en, tail);
        else graph.push(`[${last}]${tail()}`);
      } else if (fx.kind === 'blur') {
        const cmd = cmdFile(s0, s1, (t) => {
          const sg = (a * envAt(t) * VFX_BLUR * W).toFixed(2);
          return `gblur@${L}b sigma ${sg}, [enter] gblur@${L}b sigmaV ${sg}`;
        });
        graph.push(`[${last}]sendcmd=f=${cmd},gblur@${L}b=sigma=0:enable='${en}'[${L}]`);
      } else if (fx.kind === 'bw') graph.push(`[${last}]hue=s='1-${a.toFixed(4)}*${E('t')}':enable='${en}'[${L}]`);
      else vfxStatic(fx.kind, a, s0, last, L, en);
      last = L;
    }
  }
  // PiP: face cam in a corner while b-roll / screen recording is up.
  if (pip) {
    const pw = Math.round((W * e.pip.size) / 2) * 2;
    const m = 48;
    const x = e.pip.corner.endsWith('l') ? `${m}` : `W-w-${m}`;
    const y = e.pip.corner.startsWith('t') ? `${m + 120}` : `H-h-${m + 260}`;
    pipJobs.forEach(({ label, c }, i) => {
      graph.push(`[${label}]scale=${pw}:-2[pp${i}]`);
      graph.push(`[${last}][pp${i}]overlay=x=${x}:y=${y}:eof_action=pass:enable='between(t,${f3(c.start)},${f3(clipEnd(c))})*gt(${v2Active},0)'[po${i}]`);
      last = `po${i}`;
    });
  }
  // ── Effects lane (X1) ──
  const fxClips = hidden.has('X1') ? [] : e.clips.filter((c) => c.lane === 'X1' && c.fx);
  // Punch zoom + shake: a time-varying crop of the picture (before text/stickers, like the preview).
  const cam = fxClips.filter((c) => c.fx!.type === 'zoom' || c.fx!.type === 'shake');
  if (cam.length) {
    const win = (c: Clip) => `between(t,${f3(c.start)},${f3(clipEnd(c))})`;
    const ease = (c: Clip) => `max(0,min(1,min((t-${f3(c.start)})/0.12,(${f3(clipEnd(c))}-t)/0.12)))`;
    const zooms = cam.filter((c) => c.fx!.type === 'zoom');
    const shakes = cam.filter((c) => c.fx!.type === 'shake');
    const z = zooms.length ? `(1${zooms.map((c) => `+${win(c)}*${((c.fx as any).scale - 1).toFixed(3)}*${ease(c)}`).join('')})` : '1';
    const cx = zooms.length ? `(0.5${zooms.map((c) => `+${win(c)}*${((c.fx as any).x - 0.5).toFixed(3)}`).join('')})` : '0.5';
    const cy = zooms.length ? `(0.5${zooms.map((c) => `+${win(c)}*${((c.fx as any).y - 0.5).toFixed(3)}`).join('')})` : '0.5';
    const sx = shakes.length ? shakes.map((c) => `+${win(c)}*${(c.fx as any).intensity}*sin(t*53)`).join('') : '';
    const sy = shakes.length ? shakes.map((c) => `+${win(c)}*${(c.fx as any).intensity}*cos(t*47)`).join('') : '';
    // Extra 6 % margin whenever shaking so the frame never shows an edge.
    const zz = shakes.length ? `(${z}*(1${shakes.map((c) => `+0.06*${win(c)}`).join('')}))` : z;
    graph.push(
      `[${last}]crop=w='iw/${zz}':h='ih/${zz}':x='max(0,min(iw-ow,iw*(${cx}${sx})-ow/2))':y='max(0,min(ih-oh,ih*(${cy}${sy})-oh/2))',scale=${W}:${H},setsar=1[cam]`,
    );
    last = 'cam';
  }
  // Flash / blink / tint. Static regions: drawbox. Tracked boxes: a colour layer per box that
  // moves and resizes per frame (drawbox can't change geometry over time).
  for (const [i, c] of fxClips.filter((c) => c.fx!.type === 'flash').entries()) {
    const fx = c.fx as Extract<Fx, { type: 'flash' }>;
    const en = blinkRanges(c.start, c.duration, fx.count).map(([a, b]) => `between(t,${f3(a)},${f3(b)})`).join('+');
    const hex = fx.color.replace('#', '');
    if (fx.mask) {
      // The object's shape (or its outline) as a PNG sequence → framed like the video → tinted.
      const pre = fx.style === 'outline' && fx.mask.edges ? 'e' : 'm';
      const dir = mediaPath(`${fx.mask.base}/m_00000.png`).replace(/m_00000\.png$/, '');
      inputs.push('-framerate', String(fx.mask.fps), '-start_number', '0', '-i', `${dir}${pre}_%05d.png`);
      const k = n++;
      const p = fx.mask.punch > 1 ? fx.mask.punch : 1;
      const [R, G, B] = [0, 2, 4].map((o) => parseInt(hex.slice(o, o + 2), 16) / 255);
      const fit = fx.mask.space === 'out' ? `scale=${W}:${H}` : `scale=${Math.ceil(W * p)}:${Math.ceil(H * p)}:force_original_aspect_ratio=increase,crop=${W}:${H}`;
      graph.push(
        `[${k}:v]format=rgba,${fit},colorchannelmixer=rr=${R.toFixed(3)}:gg=${G.toFixed(3)}:bb=${B.toFixed(3)}:aa=${fx.opacity.toFixed(2)},setpts=PTS+${f3(c.start + fx.mask.t0)}/TB[mk${k}]`,
      );
      graph.push(`[${last}][mk${k}]overlay=eof_action=pass:enable='${en}'[fm${k}]`);
      last = `fm${k}`;
      continue;
    }
    if (fx.track?.length) {
      const nBoxes = Math.max(...fx.track.map((k) => k.boxes.length));
      const th = outlineWidth(W, H);
      const pad = (r: Region) => (fx.style === 'outline' ? outlineBox(r) : r);
      for (let j = 0; j < nBoxes; j++) {
        // only while this box is there (the object is on screen)
        const pres = trackPresence(fx.track, j, c.duration).map(([a, b]) => `between(t,${f3(c.start + a)},${f3(c.start + b)})`).join('+');
        if (!pres) continue;
        const on = `(${en})*(${pres})`;
        // one colour layer per rectangle: the whole box (fill) or its four sides (outline)
        const X = (r: Region) => pad(r).x * W;
        const Y = (r: Region) => pad(r).y * H;
        const BW = (r: Region) => Math.max(2, pad(r).w * W);
        const BH = (r: Region) => Math.max(2, pad(r).h * H);
        const rects: { x: (r: Region) => number; y: (r: Region) => number; w: (r: Region) => number; h: (r: Region) => number }[] =
          fx.style === 'outline'
            ? [
                { x: X, y: Y, w: BW, h: () => th },
                { x: X, y: (r) => Y(r) + BH(r) - th, w: BW, h: () => th },
                { x: X, y: Y, w: () => th, h: BH },
                { x: (r) => X(r) + BW(r) - th, y: Y, w: () => th, h: BH },
              ]
            : [{ x: X, y: Y, w: BW, h: BH }];
        for (const [q, rc] of rects.entries()) {
          const lbl = `fl${i}_${j}_${q}`;
          // size follows the track in the layer's own time (0 = clip start); position in timeline time
          const wE = trackExpr(fx.track, j, 0, rc.w);
          const hE = trackExpr(fx.track, j, 0, rc.h);
          graph.push(
            `color=c=0x${hex}:s=16x16:r=30:d=${f3(c.duration)},format=rgba,colorchannelmixer=aa=${fx.opacity.toFixed(2)},scale=w='${wE}':h='${hE}':eval=frame,setpts=PTS+${f3(c.start)}/TB[${lbl}c]`,
          );
          graph.push(
            `[${last}][${lbl}c]overlay=x='${trackExpr(fx.track, j, c.start, rc.x)}':y='${trackExpr(fx.track, j, c.start, rc.y)}':eval=frame:eof_action=pass:enable='${on}'[${lbl}]`,
          );
          last = lbl;
        }
      }
      continue;
    }
    if (fx.style === 'outline' && fx.region) {
      const r = outlineBox(fx.region);
      graph.push(
        `[${last}]drawbox=x=${Math.round(r.x * W)}:y=${Math.round(r.y * H)}:w=${Math.max(2, Math.round(r.w * W))}:h=${Math.max(2, Math.round(r.h * H))}:color=0x${hex}@${fx.opacity.toFixed(2)}:t=${outlineWidth(W, H)}:enable='${en}'[fl${i}]`,
      );
      last = `fl${i}`;
      continue;
    }
    const r = fx.region ?? { x: 0, y: 0, w: 1, h: 1 };
    const col = `0x${hex}@${fx.opacity.toFixed(2)}`;
    graph.push(
      `[${last}]drawbox=x=${Math.round(r.x * W)}:y=${Math.round(r.y * H)}:w=${Math.max(2, Math.round(r.w * W))}:h=${Math.max(2, Math.round(r.h * H))}:color=${col}:t=fill:enable='${en}'[fl${i}]`,
    );
    last = `fl${i}`;
  }
  // Stickers / icons (and counter icons): animated image overlays
  for (const c of fxClips.filter((c) => c.fx!.type === 'sticker' || (c.fx!.type === 'counter' && (c.fx as any).icon))) {
    const fx = c.fx as any;
    const img = fx.type === 'sticker' ? fx.image : fx.icon;
    if (!img) continue;
    inputs.push('-loop', '1', '-framerate', '30', '-t', f3(c.duration), '-i', mediaPath(img));
    const k = n++;
    const w = Math.round(fx.size * W);
    const anim = fx.type === 'sticker' && fx.anim !== 'none';
    const scale = anim ? `scale=w='${w}*${POP_EXPR}':h=-1:eval=frame` : `scale=${w}:-1`;
    const fade = fx.type === 'sticker' && fx.anim === 'float' ? `,fade=t=out:st=${f3(Math.max(0, c.duration - 0.3))}:d=0.3:alpha=1` : '';
    graph.push(`[${k}:v]format=rgba,${scale}${fade},setpts=PTS+${f3(c.start)}/TB[st${k}]`);
    const dy = fx.type === 'sticker' && fx.anim === 'float' ? `-${(0.07 * H).toFixed(1)}*min(t-${f3(c.start)},1.2)` : '';
    const tracked = fx.type === 'sticker' && fx.track?.length ? (fx.track as Track).map((k) => ({ t: k.t, boxes: k.boxes.length ? [unionBox(k.boxes)!] : [] })) : null;
    const xE = tracked ? `(${trackExpr(tracked, 0, c.start, (r) => (r.x + r.w / 2) * W)})` : (fx.x * W).toFixed(1);
    const yE = tracked ? `(${trackExpr(tracked, 0, c.start, (r) => Math.max(0.04, r.y - 0.03) * H)})` : (fx.y * H).toFixed(1);
    graph.push(
      `[${last}][st${k}]overlay=x='${xE}-overlay_w/2':y='${yE}-overlay_h/2${dy}':eval=frame:eof_action=pass:enable='between(t,${f3(c.start)},${f3(clipEnd(c))})'[so${k}]`,
    );
    last = `so${k}`;
  }

  // Motion graphics (rendered beforehand by render/mg.ts with the preview's drawing code; alpha video)
  for (const c of e.clips.filter((x) => x.lane === 'G1' && x.mg && !hidden.has('G1') && opts.mgFiles?.has(x.id)).sort((a, b) => a.start - b.start)) {
    inputs.push('-i', opts.mgFiles!.get(c.id)!);
    const k = n++;
    graph.push(`[${k}:v]format=rgba,setpts=PTS+${f3(c.start)}/TB[mg${k}]`);
    graph.push(`[${last}][mg${k}]overlay=eof_action=pass:enable='between(t,${f3(c.start)},${f3(clipEnd(c))})'[mgo${k}]`);
    last = `mgo${k}`;
  }

  graph.push(`[${last}]ass=${opts.assName}:fontsdir=${opts.fontsDir},scale=in_color_matrix=bt601:out_color_matrix=bt709,format=yuv420p[vout]`);

  // Audio
  const groups: Record<'A1' | 'A2' | 'A3', string[]> = { A1: [], A2: [], A3: [] };
  for (const lane of ['A1', 'A2', 'A3'] as const) {
    if (mutedLanes.has(lane) || hidden.has(lane)) continue;
    for (const c of e.clips.filter((x) => x.lane === lane && x.src && !x.muted).sort((a, b) => a.start - b.start)) {
      const w = audioWindow(e, c);
      const k = addInput(c, 'a', w);
      // Chain time 0 = where the input actually starts (crossfades read a little before the in point when there is source).
      const pa = Math.min(w.pre, (c.in ?? 0) / spdAt(c, 0));
      const ms = Math.max(0, Math.round((c.start - pa) * 1000));
      const vol = `volume=${((c.gain ?? 0) + (animated(c, 'volume') ? 0 : baseValue(c, 'volume'))).toFixed(1)}dB`;
      let af: string[];
      if (c.ramp?.length) {
        // Speed ramp: short chunks, each at its own tempo (pitch kept), joined back together
        const from = srcFrom(c, w.pre);
        const total = pa + c.duration + w.post;
        const N = Math.min(400, Math.max(1, Math.ceil(total / 0.2)));
        const L = `ra${k}`;
        graph.push(`[${k}:a]asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo,asplit=${N}${Array.from({ length: N }, (_, i) => `[${L}s${i}]`).join('')}`);
        for (let i = 0; i < N; i++) {
          const ta = (total * i) / N;
          const tb = (total * (i + 1)) / N;
          const sa = Math.max(0, srcAt(c, c.start - pa + ta) - from);
          const sb = Math.max(sa + 0.001, srcAt(c, c.start - pa + tb) - from);
          graph.push(`[${L}s${i}]atrim=start=${sa.toFixed(4)}:end=${sb.toFixed(4)},asetpts=PTS-STARTPTS,${[...atempo((sb - sa) / (tb - ta)), 'anull'].join(',')}[${L}c${i}]`);
        }
        graph.push(`${Array.from({ length: N }, (_, i) => `[${L}c${i}]`).join('')}concat=n=${N}:v=0:a=1[${L}]`);
        af = [`[${L}]anull`, vol];
      } else af = [`[${k}:a]asetpts=PTS-STARTPTS`, 'aresample=48000', 'aformat=channel_layouts=stereo', ...atempo(spd(c)), vol];
      if (animated(c, 'volume')) af.push(`volume='pow(10,(${propExpr(c, 'volume', (v) => v, pa)})/20)':eval=frame`);
      if (c.fadeIn) af.push(`afade=t=in:st=${f3(pa)}:d=${f3(c.fadeIn)}`);
      if (c.fadeOut) af.push(`afade=t=out:st=${f3(pa + Math.max(0, c.duration - c.fadeOut))}:d=${f3(c.fadeOut)}`);
      // Crossfades / dips (match audioGainAt)
      if (w.tin) {
        const d = w.tin.duration;
        if (isDip(w.tin.type)) af.push(`afade=t=in:st=${f3(pa)}:d=${f3(d / 2)}`);
        else {
          const st = Math.max(0, pa - d / 2);
          af.push(`afade=t=in:st=${f3(st)}:d=${f3(pa + d / 2 - st)}`);
        }
      }
      if (w.tout) {
        const d = w.tout.duration;
        if (isDip(w.tout.type)) af.push(`afade=t=out:st=${f3(pa + c.duration - d / 2)}:d=${f3(d / 2)}`);
        else af.push(`afade=t=out:st=${f3(pa + c.duration - d / 2)}:d=${f3(d)}`);
      }
      graph.push(`${af.join(',')},adelay=${ms}:all=1[a${k}]`);
      groups[lane].push(`a${k}`);
    }
  }
  const mix = (labels: string[], out: string) => {
    if (labels.length === 1) graph.push(`[${labels[0]}]anull[${out}]`);
    else graph.push(`${labels.map((l) => `[${l}]`).join('')}amix=inputs=${labels.length}:normalize=0:duration=longest[${out}]`);
  };
  const present: string[] = [];
  if (groups.A1.length) mix(groups.A1, 'voice');
  if (groups.A2.length) mix(groups.A2, 'music');
  if (groups.A3.length) mix(groups.A3, 'sfx');
  const ducked = groups.A2.length && groups.A1.length && e.clips.some((c) => c.lane === 'A2' && c.duck !== false);
  if (ducked) {
    graph.push('[voice]asplit[voice][vsc]');
    graph.push('[music][vsc]sidechaincompress=threshold=0.02:ratio=10:attack=15:release=350[musicd]');
  }
  if (groups.A1.length) present.push('voice');
  if (groups.A2.length) present.push(ducked ? 'musicd' : 'music');
  if (groups.A3.length) present.push('sfx');
  if (present.length) {
    const mixed = present.length === 1 ? `[${present[0]}]anull` : `${present.map((l) => `[${l}]`).join('')}amix=inputs=${present.length}:normalize=0:duration=longest`;
    graph.push(`${mixed},apad=whole_dur=${f3(D)},atrim=0:${f3(D)},loudnorm=I=-14:TP=-1:LRA=11,aresample=48000[aout]`);
  } else {
    graph.push(`anullsrc=r=48000:cl=stereo,atrim=0:${f3(D)}[aout]`);
  }

  const args = [
    '-hide_banner',
    '-y',
    ...inputs,
    '-filter_complex_script',
    'graph.txt',
    '-map',
    '[vout]',
    '-map',
    '[aout]',
    ...opts.encoder,
    '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
    '-pix_fmt',
    'yuv420p',
    '-r',
    '30',
    '-t',
    f3(D),
    '-c:a',
    'aac',
    '-b:a',
    '192k',
    '-movflags',
    '+faststart',
    opts.out,
  ];
  return { args, graph: graph.join(';\n'), duration: D, files };
}

export async function exportTimeline(timelineId: string, ctx: JobCtx) {
  const tl = db.prepare('SELECT * FROM timelines WHERE id=?').get(timelineId) as any;
  if (!tl) throw new Error('Timeline not found');
  const e = normaliseEdl(JSON.parse(tl.edl_json));
  if (edlDuration(e) <= 0) throw new Error('The timeline is empty');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const safe = String(tl.name).replace(/[^a-z0-9]+/gi, '_').replace(/^_|_$/g, '').slice(0, 60) || 'reel';
  const work = path.join(config.mediaDir, 'exports', timelineId, stamp);
  fs.mkdirSync(path.join(work, 'fonts'), { recursive: true });
  // Fonts + subtitles live in the working dir so filter paths need no escaping (Windows drive colons).
  const fontSrc = path.join(config.resourcesDir, 'resources', 'fonts');
  const fontDir = fs.existsSync(fontSrc) ? fontSrc : path.join(config.resourcesDir, 'fonts');
  for (const f of fs.existsSync(fontDir) ? fs.readdirSync(fontDir) : []) if (/\.(otf|ttf)$/i.test(f)) fs.copyFileSync(path.join(fontDir, f), path.join(work, 'fonts', f));
  fs.writeFileSync(path.join(work, 'captions.ass'), buildAss(e));
  const out = path.join(work, `${safe}.mp4`);
  const srt = path.join(work, `${safe}.srt`);
  fs.writeFileSync(srt, buildSrt(e));

  const enc = await videoEncoder();
  // Source sizes, for layers that need exact picture sizes (vignettes on moved/cropped pictures)
  const dims = new Map<string, { w: number; h: number }>();
  for (const src of new Set(e.clips.filter((c) => c.src && (c.vignette || c.matte)).map((c) => c.src!))) {
    const pr = await probe(mediaPath(src)).catch(() => null);
    if (pr?.width) dims.set(src, { w: pr.width, h: pr.height });
  }
  // How each video's colours were made (for matching the preview's colours)
  const matrix = new Map<string, 'bt709' | 'bt601'>();
  for (const src of new Set(e.clips.filter((c) => c.src && !/\.(png|jpe?g|webp|gif)$/i.test(c.src) && !c.lane.startsWith('A')).map((c) => c.src!))) {
    const pr = await probe(mediaPath(src)).catch(() => null);
    matrix.set(src, sourceMatrix(pr ? { height: pr.height, colorSpace: pr.colorSpace } : undefined));
  }
  // smooth slow-mo proxies carry their source's colours
  for (const c of e.clips) if (c.flow && c.src && matrix.has(c.src)) matrix.set(c.flow.src, matrix.get(c.src)!);
  // Motion graphics: drawn frame by frame (same code as the preview) into alpha videos, cached
  const mgFiles = new Map<string, string>();
  const mgClips = e.clips.filter((c) => c.lane === 'G1' && c.mg && !e.lanes.find((l) => l.id === 'G1')?.hidden);
  for (const [i, c] of mgClips.entries()) {
    ctx.step(`Drawing motion graphics (${i + 1}/${mgClips.length})`, 0.01);
    mgFiles.set(c.id, path.resolve(await renderMgClip(c, e.width, e.height, 30)));
  }
  const { args, graph, duration, files } = buildRender(e, { assName: 'captions.ass', fontsDir: 'fonts', encoder: [...encoderArgs(enc)], out: path.basename(out), dims, matrix, mgFiles });
  fs.writeFileSync(path.join(work, 'graph.txt'), graph);
  for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(work, name), content);
  ctx.step('Rendering', 0.02);
  const r = await run(ffmpegPath, args, {
    timeoutMs: 2 * 60 * 60_000,
    cwd: work,
    onStderr: (s) => {
      const m = s.match(/time=(\d+):(\d+):([\d.]+)/);
      if (m) ctx.step('Rendering', Math.min(0.98, (Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])) / duration));
    },
  });
  if (r.code !== 0) {
    fs.writeFileSync(path.join(work, 'ffmpeg.log'), r.stderr);
    throw new Error(`Export failed: ${r.stderr.split('\n').filter(Boolean).slice(-4).join(' ')}`);
  }
  // One-pass loudnorm can land a few LU off on short reels. Second pass: measure the render, then
  // apply loudnorm with the measured values (linear when possible). Video is stream-copied.
  ctx.step('Checking loudness', 0.99);
  let lufs = await measureLufs(out);
  if (lufs != null && Math.abs(-14 - lufs) > 0.5) {
    const m = await loudnormMeasure(out);
    if (m) {
      const tmp = path.join(work, `${safe}.fixed.mp4`);
      const af = `loudnorm=I=-14:TP=-1:LRA=11:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true,aresample=48000`;
      const g = await run(ffmpegPath, ['-hide_banner', '-y', '-i', out, '-c:v', 'copy', '-af', af, '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', tmp], {
        timeoutMs: 30 * 60_000,
      });
      if (g.code === 0) {
        fs.renameSync(tmp, out);
        lufs = await measureLufs(out);
      }
    }
  }
  const q = await probe(out);
  const id = nanoid(10);
  const meta = { duration: q.duration, encoder: enc, bytes: fs.statSync(out).size, lufs: lufs ?? undefined };
  db.prepare('INSERT INTO exports (id,timeline_id,path,srt_path,meta_json) VALUES (?,?,?,?,?)').run(id, timelineId, out, srt, JSON.stringify(meta));
  return { id, url: mediaUrl(out), srt: mediaUrl(srt), ...meta };
}

async function measureLufs(file: string): Promise<number | null> {
  const r = await run(ffmpegPath, ['-hide_banner', '-nostats', '-i', file, '-vn', '-af', 'ebur128', '-f', 'null', '-'], { timeoutMs: 10 * 60_000 });
  const m = [...r.stderr.matchAll(/^\s+I:\s+(-?[\d.]+) LUFS/gm)].pop();
  return m ? Number(m[1]) : null;
}

async function loudnormMeasure(file: string): Promise<Record<string, string> | null> {
  const r = await run(ffmpegPath, ['-hide_banner', '-nostats', '-i', file, '-vn', '-af', 'loudnorm=I=-14:TP=-1:LRA=11:print_format=json', '-f', 'null', '-'], {
    timeoutMs: 10 * 60_000,
  });
  const m = r.stderr.match(/\{[\s\S]*?"target_offset"[\s\S]*?\}/);
  try {
    return m ? JSON.parse(m[0]) : null;
  } catch {
    return null;
  }
}
