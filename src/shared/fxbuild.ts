/**
 * AI edit commands: the plan Claude returns, how triggers resolve to moments, and how a plan +
 * the moments you approved become clips (one group, one undo step).
 */
import type { Mg } from './mg';
import { findOccurrences, type TWord } from './align';
import { newId, OVERLAY_LANES, r3, RAMP_PRESETS, setRamp, setSpeed, splitAt, type Clip, type Ramp } from './edl';
export type { Clip };
import type { Fx, Region, TransDef } from './fx';
import { LEAK_IDS, VFX, VFX_ANIM_IDS, VFX_IDS, type LeakPalette, type VfxAnim, type VfxKind } from './vfx';
import { trackAt, unionBox, type Track } from './track';
import { keyframes, propAt, type Keyframe, type Prop } from './anim';
import { clipEnd, type Edl } from './edl';
import { prevOnLane, TRANS_IDS } from './transitions';

export type TriggerKind = 'phrase' | 'visual' | 'visible' | 'audio' | 'markers' | 'times' | 'playhead' | 'selection' | 'every' | 'cuts';
export type ActionType = 'sticker' | 'text' | 'counter' | 'sfx' | 'flash' | 'highlight' | 'zoom' | 'shake' | 'animate' | 'transition' | 'crop' | 'adjust' | 'cut' | 'marker' | 'speed' | 'effect' | 'overlay' | 'key' | 'graphic';
/** Which clips an action changes: the clip at each moment (default), every picture clip, the selected ones, or every clip cut from the same video. */
export type Scope = 'at_moments' | 'all' | 'selected' | 'same_source';

export interface EditAction {
  type: ActionType;
  offset?: number; // seconds after the moment (can be negative)
  duration?: number;
  // sticker / counter
  icon?: string; // emoji (e.g. "🍉") or an image asset id
  label?: string; // e.g. "+1" next to a sticker
  // text
  text?: string;
  color?: string;
  size?: number; // sticker/counter: fraction of width; text: px at 1080 wide
  x?: number;
  y?: number;
  anim?: 'pop' | 'float' | 'none' | VfxAnim;
  at_region?: boolean; // place on / around the drawn region
  // counter
  prefix?: string;
  start_value?: number;
  step?: number;
  counter_from?: 'beginning' | 'first';
  // sfx
  sound?: string;
  gain?: number;
  // flash / highlight
  count?: number;
  opacity?: number;
  style?: 'outline' | 'fill'; // highlight: an outline around the object (default) or a see-through tint over it
  // key: green / blue screen removal (color = the screen colour, detected when left out)
  similarity?: number;
  spill?: number;
  // overlay: one of the editor's imported overlays (light leak / burn / dust video or image) over the picture
  asset?: string; // its id (or name)
  blend?: 'normal' | 'screen' | 'add' | 'multiply' | 'overlay' | 'lighten' | 'darken';
  src?: string; // filled in by the server from the asset
  src_duration?: number; // seconds (0 for a still image)
  // effect: a picture effect (vfx.ts) while it lasts, optionally animated
  effect?: VfxKind;
  // (anim above also takes an effect animation: steady / build / fade / in-out / pulse / flicker)
  rate?: number;
  beat_at?: number; // timeline time of a beat (pulses line up with it; filled in from the music)
  palette?: LeakPalette;
  // speed: steady `speed`, or a curve (`ramp` points over 0..1 of the stretch, or a `ramp_preset` id); smooth = optical flow
  speed?: number;
  ramp?: [number, number][];
  ramp_preset?: string;
  smooth?: boolean;
  // cut: split clips at every moment ("cut the music on every beat")
  cut_target?: 'music' | 'picture' | 'all' | 'selected';
  // zoom / shake
  scale?: number;
  // animate: keyframes on an existing clip
  target?: 'picture' | 'selected' | 'text'; // main video under the moment / the selected clip / the title under the moment
  property?: 'x' | 'y' | 'scale' | 'rotation' | 'opacity' | 'volume';
  from?: number; // value at the moment (default: whatever it is now)
  to?: number;
  hold?: number; // seconds to stay at `to` before going back; omit to stay
  ease?: 'linear' | 'ease' | 'hold';
  // transition between clips
  transition?: string; // dissolve, dip-black, slide-left, push-left, wipe-left, zoom-in, …
  all_cuts?: boolean; // every cut on the main video instead of the cuts at the moments
  design?: string; // invent a new transition from this description (the server designs it into `custom`)
  preset_name?: string; // use a saved (or built-in style) transition by name
  save_as?: string; // also save the transition as a preset with this name
  custom?: TransDef; // a custom transition (filled in by the server)
  preset?: string; // id of the preset it came from
  settings?: Record<string, string>; // graphic: values for its {{settings}} (text, numbers, colours)
  mg?: Mg; // graphic: the motion graphic (filled in by the server: a template, a saved one, or designed)
  mg_duration?: number;
  beat?: 'beat' | 'downbeat' | 'hit' | 'drop'; // graphic: kick on the music
  beat_type?: 'pulse' | 'jump' | 'shake' | 'tilt';
  count_markers?: boolean; // graphic: its counter steps +1 at each marker
  // which clips (animate / crop / adjust)
  scope?: Scope;
  // crop: fractions to cut off, or detect the bars (taskbar, title bar, black bars) automatically
  crop?: { l?: number; t?: number; r?: number; b?: number };
  detect?: 'bars';
  fill?: boolean; // scale the cropped picture up so it fills the frame
  // adjust: colour grade (see color.ts)
  grade?: { exposure?: number; brightness?: number; contrast?: number; saturation?: number; hue?: number; temperature?: number; tint?: number; fade?: number };
  intensity?: number;
}

export interface EditPlan {
  /** What Claude says back in the chat. */
  reply?: string;
  /** Nothing to change: the reply answers a question or asks one. */
  ask?: boolean;
  /** Revises the change applied in the previous turn: the app takes that back first. */
  replace_last?: boolean;
  understood: string; // one sentence: what ARK will do
  trigger: {
    kind: TriggerKind;
    phrase?: string;
    at?: 'start' | 'end';
    event?: string; // visual: what to look for ("the player picks up a melon slice")
    snap_to_sound?: boolean; // visual: lock onto the nearest sound onset (pickups, hits, breaks)
    times?: number[];
    interval?: number;
    from?: number;
    to?: number;
    // audio: moments from the sound
    audio_event?: 'beat' | 'downbeat' | 'onset' | 'drop';
    every?: number; // every Nth event (2 = every other beat); 0.5 = also halfway between beats
    source?: 'music' | 'video' | 'voice' | 'any';
    min_strength?: number; // onsets: 0..1, only the harder hits
    // visible: while target_object is on screen, within this part of the timeline
    within?: 'all' | 'clip' | 'from_playhead' | 'range';
  };
  target_object: string; // what the effect sits on ("obsidian towers"), located by vision; "" when none
  needs_region: boolean;
  region_prompt: string; // e.g. "Drag a box around the obsidian towers"
  actions: EditAction[];
  notes: string[]; // caveats shown to the user
  /** "effects" (default) adds clips at moments; "cleanup" cuts dead air / fillers from the main video instead. */
  operation?: { type: 'effects' | 'cleanup'; silences?: boolean; fillers?: boolean; speech_only?: boolean; max_pause?: number; captions?: boolean };
}

export interface Moment {
  t: number;
  dur?: number; // a stretch of time (e.g. while the object is on screen), not an instant
  label: string;
  confidence?: number;
  thumb?: { src: string; t: number }; // source frame for the review list
  track?: Track; // where the target object is, keyframes relative to the moment
  mask?: { base: string; fps: number; count: number; t0: number; aspect: number; punch: number; space?: 'src' | 'out'; edges?: boolean }; // outline, t0 relative to the moment
  tracker?: string; // which backend followed it
}

export interface TriggerContext {
  words: TWord[]; // timeline-time words
  markers: { t: number; label: string }[];
  playhead: number;
  selection: { start: number; end: number } | null;
  duration: number;
  cuts?: number[]; // where one clip cuts to the next on the main video
}

/** Turn a trigger into concrete moments on the timeline. */
export function resolveTrigger(trig: EditPlan['trigger'], ctx: TriggerContext): Moment[] {
  const clamp = (t: number) => Math.max(0, Math.min(ctx.duration, t));
  switch (trig.kind) {
    case 'visual':
    case 'visible':
    case 'audio':
      return []; // found on the server (vision / audio analysis)
    case 'phrase': {
      if (!trig.phrase || !ctx.words.length) return [];
      return findOccurrences(trig.phrase, ctx.words, 0.6)
        .sort((a, b) => a.from - b.from)
        .map((o) => {
          const said = ctx.words.slice(o.from, o.to);
          return { t: r3(trig.at === 'end' ? said[said.length - 1].end : said[0].start), label: `“${said.map((w) => w.w).join(' ')}”` };
        });
    }
    case 'cuts':
      return (ctx.cuts ?? []).filter((t) => t >= (trig.from ?? 0) - 1e-3 && t <= (trig.to ?? Infinity) + 1e-3).map((t) => ({ t: r3(t), label: 'cut' }));
    case 'markers':
      return [...ctx.markers].sort((a, b) => a.t - b.t).map((m) => ({ t: r3(m.t), label: m.label || 'marker' }));
    case 'times':
      return (trig.times ?? []).filter((t) => t >= 0 && t <= ctx.duration).sort((a, b) => a - b).map((t) => ({ t: r3(t), label: 'time' }));
    case 'playhead':
      return [{ t: r3(clamp(ctx.playhead)), label: 'playhead' }];
    case 'selection':
      return ctx.selection ? [{ t: r3(ctx.selection.start), label: 'selected clip' }] : [];
    case 'every': {
      const step = Math.max(0.5, trig.interval ?? 5);
      const out: Moment[] = [];
      for (let t = clamp(trig.from ?? 0); t <= clamp(trig.to ?? ctx.duration) && out.length < 500; t += step) out.push({ t: r3(t), label: `every ${step} s` });
      return out;
    }
  }
}

const DEFAULT_DUR: Record<ActionType, number> = { sticker: 1.2, text: 1.5, counter: 0, sfx: 0, flash: 0.8, highlight: 1.5, zoom: 0.8, shake: 0.5, animate: 1, transition: 0.5, crop: 0, adjust: 0, cut: 0, marker: 0, speed: 0, effect: 0.8, overlay: 2, key: 0, graphic: 3 };
const SFX_LEN: Record<string, number> = { whoosh: 0.6, pop: 0.09, hit: 0.5, riser: 1.2, bing: 0.6, ding: 0.9, coin: 0.43, boom: 0.9 };

export interface BuildContext {
  region: Region | null;
  duration: number; // timeline length
  icon: (icon: string) => string | null; // emoji / asset id → image URL
  sfxUrl: (name: string) => string;
  sfxNames: string[];
}

/** Sticker / text animation (an effect animation name falls back to the default). */
const popAnim = (x: EditAction['anim'], d: 'pop' | 'float'): 'pop' | 'float' | 'none' => (x === 'pop' || x === 'float' || x === 'none' ? x : d);

/** An effect action → the effect (strength, animation, pulse rate, leak colours). */
function vfxOf(a: EditAction, kind: VfxKind, start = 0): Fx {
  return {
    type: 'vfx',
    kind,
    amount: Math.max(0.05, Math.min(1, a.intensity ?? (kind === 'leak' ? 0.8 : 0.6))),
    anim: a.anim && (VFX_ANIM_IDS as readonly string[]).includes(a.anim) && a.anim !== 'steady' ? (a.anim as VfxAnim) : undefined,
    rate: a.anim === 'pulse' ? Math.max(0.1, Math.min(16, a.rate ?? 2)) : undefined,
    phase: a.anim === 'pulse' && a.beat_at != null ? +(a.beat_at - start).toFixed(4) : undefined,
    palette: kind === 'leak' && a.palette && LEAK_IDS.includes(a.palette) ? a.palette : undefined,
  };
}

/** Where one clip cuts to the next on the main video (V1). */
export const cutTimes = (e: Edl) =>
  e.clips
    .filter((c) => c.lane === 'V1' && c.src && e.clips.some((x) => x.id !== c.id && x.lane === 'V1' && Math.abs(clipEnd(x) - c.start) < 0.05))
    .map((c) => c.start)
    .sort((x, y) => x - y);

/** Plan + approved moments → clips (all sharing one group id). */
export function buildFxClips(plan: EditPlan, input: (number | { t: number; dur?: number; track?: Track; mask?: Moment['mask'] })[], b: BuildContext): { clips: Clip[]; group: string; warnings: string[] } {
  const group = newId();
  const clips: Clip[] = [];
  const warnings: string[] = [];
  const moments = input.map((m) => (typeof m === 'number' ? { t: m, dur: undefined, track: undefined, mask: undefined } : m)).sort((x, y) => x.t - y.t);
  const maskOf = (t: number) => moments.find((m) => m.t === t)?.mask;
  const ts = moments.map((m) => m.t);
  const trackOf = (t: number) => moments.find((m) => m.t === t)?.track;
  /** Track re-based to a clip that starts `off` seconds after the moment. */
  const shift = (tr: Track, off: number): Track => tr.map((k) => ({ t: +(k.t - off).toFixed(3), boxes: k.boxes }));
  const rc = b.region ? { x: b.region.x + b.region.w / 2, y: b.region.y + b.region.h / 2 } : null;
  const place = (a: EditAction, dx = 0.5, dy = 0.5) => (a.at_region && rc ? { x: rc.x, y: Math.max(0.04, b.region!.y - 0.03) } : { x: a.x ?? dx, y: a.y ?? dy });
  let overlayN = 0;
  const fx = (start: number, duration: number, f: Fx, name: string): Clip => ({ id: newId(), lane: 'X1', start: r3(Math.max(0, start)), duration: r3(Math.max(0.05, duration)), fx: f, group, name });

  for (const a of plan.actions) {
    const off = a.offset ?? 0;
    // a motion graphic on the Graphics track at each moment (its settings filled in)
    if (a.type === 'graphic') {
      if (!a.mg) {
        warnings.push(`Graphic “${a.preset_name ?? a.design ?? '?'}” could not be made.`);
        continue;
      }
      const mg: Mg = { ...a.mg, params: { ...a.mg.params, ...a.settings } };
      for (const m of moments) {
        const start = r3(Math.max(0, m.t + off));
        const c: Clip = { id: newId(), lane: 'G1', start, duration: r3(Math.max(0.3, a.duration ?? a.mg_duration ?? DEFAULT_DUR.graphic)), mg: structuredClone(mg), name: mg.name ?? 'Graphic', group };
        // on the located thing: the graphic sits just above it and follows it
        const tr = a.at_region ? trackOf(m.t) : undefined;
        const keys = (tr ?? []).filter((k) => k.boxes[0]).map((k) => ({ t: m.t + k.t, b: k.boxes[0] }));
        const box0 = keys.length ? keys.reduce((p, q) => (Math.abs(q.t - start) < Math.abs(p.t - start) ? q : p)).b : b.region;
        if (box0) {
          const ls = c.mg!.layers;
          const gx = ls.reduce((s2, l) => s2 + l.x, 0) / Math.max(1, ls.length);
          const gy = Math.max(...ls.map((l) => l.y));
          c.tf = { x: r3(box0.x + box0.w / 2 - gx), y: r3(Math.max(0.06, box0.y - 0.04) - gy) };
        }
        if (keys.length > 1) {
          const a0 = Math.max(1e-6, keys[0].b.w * keys[0].b.h);
          c.mg!.link = { ...c.mg!.link, follow: { keys: keys.map((k) => ({ t: r3(k.t), x: +(k.b.x + k.b.w / 2).toFixed(5), y: +(k.b.y + k.b.h / 2).toFixed(5), s: +Math.sqrt((k.b.w * k.b.h) / a0).toFixed(4) })), scale: false, ref: start } };
        }
        clips.push(c);
      }
      continue;
    }
    // an imported overlay: over the whole video (scope all) or at each moment; short videos repeat to fill.
    // Each overlay action gets its own overlay track (O1, O2, O3).
    if (a.type === 'overlay') {
      const lane = OVERLAY_LANES[Math.min(OVERLAY_LANES.length - 1, overlayN++)];
      if (!a.src) {
        warnings.push(`Overlay “${a.asset ?? '?'}” not found in your media.`);
        continue;
      }
      const spans = a.scope === 'all' ? [[0, b.duration]] : moments.map((m) => [m.t + off, a.duration ?? m.dur ?? (a.src_duration || DEFAULT_DUR.overlay)]);
      for (const [s0, len] of spans) {
        const piece = a.src_duration && a.src_duration > 0.1 ? a.src_duration : len;
        for (let t0 = Math.max(0, s0); t0 < s0 + len - 0.05; t0 += piece)
          clips.push({
            id: newId(),
            lane,
            start: r3(t0),
            duration: r3(Math.min(piece, s0 + len - t0)),
            src: a.src,
            in: 0,
            muted: true,
            blend: a.blend ?? 'screen',
            tf: a.opacity != null && a.opacity < 1 ? { opacity: Math.max(0.05, a.opacity) } : undefined,
            name: `Overlay ${a.asset ?? ''}`.trim(),
            group,
          } as Clip);
      }
      continue;
    }
    // an effect over the whole video: one clip, whatever the moments are
    if (a.type === 'effect' && a.scope === 'all') {
      const kind = VFX_IDS.includes(a.effect as VfxKind) ? (a.effect as VfxKind) : 'glitch';
      clips.push(fx(0, b.duration, vfxOf(a, kind), VFX.find((v) => v.id === kind)!.label));
      continue;
    }
    if (a.type === 'counter') {
      if (!ts.length) continue;
      const fromStart = (a.counter_from ?? 'beginning') === 'beginning';
      const start = fromStart ? 0 : Math.max(0, ts[0] + off);
      const end = Math.max(start + 0.5, b.duration);
      const img = a.icon ? b.icon(a.icon) : null;
      if (a.icon && !img) warnings.push(`Counter icon “${a.icon}” not found; showing the number only.`);
      clips.push(
        fx(start, end - start, {
          type: 'counter',
          icon: img ?? undefined,
          prefix: a.prefix ?? '',
          x: a.x ?? 0.8,
          y: a.y ?? 0.06,
          size: a.size ?? 0.07,
          start: a.start_value ?? 0,
          step: a.step ?? 1,
          steps: ts.map((t) => r3(Math.max(0, t + off - start))),
        }, 'Counter'),
      );
      continue;
    }
    for (const m of moments) {
      const t = m.t;
      const at = t + off;
      // a stretch (e.g. while the object is on screen) lasts as long as the stretch unless told otherwise
      const dur = a.duration ?? (m.dur != null ? Math.max(0.1, m.dur - off) : DEFAULT_DUR[a.type]);
      if (a.type === 'sfx') {
        const name = a.sound && b.sfxNames.includes(a.sound) ? a.sound : 'pop';
        if (a.sound && name !== a.sound) warnings.push(`No “${a.sound}” sound; used “pop”.`);
        clips.push({ id: newId(), lane: 'A3', start: r3(Math.max(0, at)), duration: SFX_LEN[name] ?? 0.6, src: b.sfxUrl(name), in: 0, gain: a.gain ?? -6, name, group });
      } else if (a.type === 'sticker') {
        const img = a.icon ? b.icon(a.icon) : null;
        if (!img) {
          warnings.push(`Sticker icon “${a.icon ?? '?'}” not available.`);
          continue;
        }
        const tr = a.at_region ? trackOf(t) : undefined;
        let p = place(a);
        if (tr?.length) {
          const u = unionBox(trackAt(tr, off));
          if (u) p = { x: u.x + u.w / 2, y: Math.max(0.04, u.y - 0.03) };
        }
        clips.push(
          fx(
            at,
            dur,
            { type: 'sticker', image: img, x: p.x, y: p.y, size: a.size ?? 0.09, anim: popAnim(a.anim, 'float'), label: a.label || undefined, track: tr?.length ? shift(tr, off) : undefined },
            `Sticker${a.label ? ` ${a.label}` : ''}`,
          ),
        );
      } else if (a.type === 'text') {
        const p = place(a, 0.5, 0.3);
        clips.push(fx(at, dur, { type: 'text', text: a.text ?? '', x: p.x, y: p.y, size: a.size ?? 90, color: a.color ?? '#ffffff', anim: popAnim(a.anim, 'pop') }, `Text ${a.text ?? ''}`));
      } else if (a.type === 'flash') {
        const tr = a.at_region ? trackOf(t) : undefined;
        if (a.at_region && !b.region && !tr?.length) warnings.push('Nothing located and no region drawn, so the flash covers the whole frame.');
        const region = tr?.length ? unionBox(trackAt(tr, off)) : a.at_region ? b.region : null;
        clips.push(
          fx(
            at,
            dur,
            {
              type: 'flash',
              style: 'fill',
              color: a.color ?? '#ff2a2a',
              opacity: a.opacity ?? 0.45,
              count: a.count ?? 2,
              region,
              track: tr?.length ? shift(tr, off) : undefined,
              mask: a.at_region && maskOf(t) ? { ...maskOf(t)!, t0: +(maskOf(t)!.t0 - off).toFixed(3) } : undefined,
            },
            `Flash ×${a.count ?? 2}${a.at_region && maskOf(t) ? ' (outline)' : tr?.length ? ' (tracked)' : ''}`,
          ),
        );
      } else if (a.type === 'highlight') {
        const tr = trackOf(t);
        const mk = maskOf(t);
        if (!tr?.length && !mk && !b.region) {
          warnings.push(`Couldn’t find “${plan.target_object || 'the target'}” at ${t.toFixed(1)} s, so nothing is highlighted there.`);
          continue;
        }
        const style = a.style ?? 'outline';
        clips.push(
          fx(
            at,
            dur,
            {
              type: 'flash',
              color: a.color ?? '#ffd21f',
              opacity: a.opacity ?? (style === 'outline' ? 1 : 0.4),
              count: a.count ?? 0,
              style,
              region: tr?.length ? null : b.region,
              track: tr?.length ? shift(tr, off) : undefined,
              mask: mk ? { ...mk, t0: +(mk.t0 - off).toFixed(3) } : undefined,
            },
            `Highlight${plan.target_object ? ` ${plan.target_object.split('(')[0].trim()}` : ''}`,
          ),
        );
      } else if (a.type === 'effect') {
        const kind = VFX_IDS.includes(a.effect as VfxKind) ? (a.effect as VfxKind) : 'glitch';
        if (a.effect && kind !== a.effect) warnings.push(`No “${a.effect}” effect; used glitch.`);
        clips.push(fx(at, dur, vfxOf(a, kind, at), VFX.find((v) => v.id === kind)!.label));
      } else if (a.type === 'zoom') {
        const tr = a.at_region ? trackOf(t) : undefined;
        const u = tr?.length ? unionBox(trackAt(tr, off)) : null;
        const p = u ? { x: u.x + u.w / 2, y: u.y + u.h / 2 } : a.at_region && rc ? rc : { x: a.x ?? 0.5, y: a.y ?? 0.5 };
        clips.push(fx(at, dur, { type: 'zoom', scale: a.scale ?? 1.25, x: p.x, y: p.y }, `Zoom ${a.scale ?? 1.25}×`));
      } else if (a.type === 'shake') {
        clips.push(fx(at, dur, { type: 'shake', intensity: a.intensity ?? 0.015 }, 'Shake'));
      }
    }
  }
  return { clips, group, warnings: [...new Set(warnings)] };
}

/** Picture clips an action with a scope applies to. `anchor` = the selected clip, or the picture under the playhead. */
export function scopeTargets(e: Edl, scope: Scope | undefined, selectedIds: string[], anchor: Clip | null): Clip[] {
  const pics = e.clips.filter((c) => (c.lane === 'V1' || c.lane === 'V2') && c.src);
  if (scope === 'all') return pics;
  if (scope === 'selected') {
    const sel = pics.filter((c) => selectedIds.includes(c.id));
    if (sel.length) return sel;
  }
  if (scope === 'same_source' || scope === 'selected') return anchor?.src ? pics.filter((c) => c.src === anchor.src) : pics;
  return [];
}

/**
 * `animate` actions: keyframes on clips that already exist (CapCut-style), e.g. "slowly zoom in on the video over 3 s",
 * "fade the music down at the end", "spin the title in". One pair (or trio, with hold) of keyframes per moment.
 */
export function applyAnimations(e: Edl, plan: EditPlan, moments: number[], selectedId: string | null): { edl: Edl; changed: string[]; warnings: string[] } {
  const warnings: string[] = [];
  const changed = new Set<string>();
  let clips = e.clips;
  for (const a of plan.actions.filter((x) => x.type === 'animate')) {
    const p = (a.property ?? 'scale') as Prop;
    if (a.to == null) {
      warnings.push(`Animate ${p}: no target value.`);
      continue;
    }
    // With a scope, every target clip animates from its own start (e.g. "slowly zoom in on every clip").
    const anchor = selectedId ? e.clips.find((c) => c.id === selectedId) ?? null : null;
    const scoped = a.scope && a.scope !== 'at_moments' ? scopeTargets({ ...e, clips }, a.scope, selectedId ? [selectedId] : [], anchor ?? clips.find((c) => c.lane === 'V1' && moments[0] != null && moments[0] >= c.start && moments[0] < clipEnd(c)) ?? null) : null;
    const runs: { t0: number; only?: string }[] = scoped ? scoped.map((c) => ({ t0: c.start, only: c.id })) : moments.map((t0) => ({ t0 }));
    for (const { t0, only } of runs) {
      const at = t0 + (a.offset ?? 0);
      const lanes = a.target === 'text' ? ['T2', 'G1'] : p === 'volume' ? ['A1', 'A2'] : ['V2', 'V1'];
      const c = only
        ? clips.find((x) => x.id === only)
        : a.target === 'selected' && selectedId
          ? clips.find((x) => x.id === selectedId)
          : lanes.map((l) => clips.find((x) => x.lane === l && at >= x.start - 1e-3 && at < clipEnd(x))).find(Boolean);
      if (!c) {
        warnings.push(`Nothing to animate at ${at.toFixed(1)} s.`);
        continue;
      }
      const rel = Math.max(0, Math.min(c.duration, at - c.start));
      const dur = Math.max(0.05, a.duration ?? 1);
      const ease = a.ease ?? 'ease';
      const before = propAt(c, p, rel);
      const from = a.from ?? before;
      const end = Math.min(c.duration, rel + dur);
      const add: Keyframe[] = [{ t: r3(rel), v: from, ease }, { t: r3(end), v: a.to, ease }];
      if (a.hold != null && end + a.hold < c.duration) add.push({ t: r3(end + a.hold), v: a.to, ease }, { t: r3(Math.min(c.duration, end + a.hold + dur)), v: before, ease });
      // keep existing keyframes outside the new stretch; anchor the old value just before it
      const span = [rel - 1e-3, add[add.length - 1].t + 1e-3];
      const old = keyframes(c, p).filter((k) => k.t < span[0] || k.t > span[1]);
      if (!old.length && rel > 0.05 && a.from != null) add.unshift({ t: 0, v: before, ease: 'hold' });
      const kf = [...old, ...add].sort((x, y) => x.t - y.t);
      clips = clips.map((x) => (x.id === c.id ? { ...x, kf: { ...(x.kf ?? {}), [p]: kf } } : x));
      changed.add(c.id);
    }
  }
  return { edl: { ...e, clips }, changed: [...changed], warnings };
}

/** `transition` actions: set transitions on the cuts of the main video (all of them, or the cut nearest each moment). */
export function applyTransitions(e: Edl, plan: EditPlan, moments: number[]): { edl: Edl; changed: string[]; warnings: string[] } {
  const warnings: string[] = [];
  const changed = new Set<string>();
  let clips = e.clips;
  const valid = new Set(TRANS_IDS as readonly string[]);
  for (const a of plan.actions.filter((x) => x.type === 'transition')) {
    const type = a.custom ? 'custom' : valid.has(a.transition ?? '') ? (a.transition as string) : 'dissolve';
    if (!a.custom && a.transition && type !== a.transition) warnings.push(`No “${a.transition}” transition; used a dissolve.`);
    const cuts = clips.filter((c) => c.lane === 'V1' && c.src && prevOnLane({ ...e, clips }, c));
    if (!cuts.length) {
      warnings.push('There are no cuts between clips on the main video yet (split it first).');
      continue;
    }
    const pick = a.all_cuts || !moments.length ? cuts : moments.map((t) => cuts.reduce((b, c) => (Math.abs(c.start - t) < Math.abs(b.start - t) ? c : b)));
    for (const c of pick) {
      const duration = Math.max(0.1, Math.min(3, a.duration ?? 0.5));
      const transIn = a.custom ? { type: 'custom', duration, def: a.custom, preset: a.preset } : { type, duration };
      clips = clips.map((x) => (x.id === c.id ? { ...x, transIn } : x));
      changed.add(c.id);
    }
  }
  return { edl: { ...e, clips }, changed: [...changed], warnings };
}

/**
 * `cut` actions: razor the chosen clips at every moment ("cut the music on every beat").
 * music = the music lane (A2); picture = the main video (V1/V2, with its linked sound); all = everything; selected = the selected clips.
 */
export function applyCuts(e: Edl, plan: EditPlan, moments: number[], selectedIds: string[]): { edl: Edl; changed: string[]; warnings: string[] } {
  const warnings: string[] = [];
  const changed = new Set<string>();
  let edl = e;
  for (const a of plan.actions.filter((x) => x.type === 'cut')) {
    const target = a.cut_target ?? 'music';
    const pick = (c: Clip) =>
      target === 'all'
        ? !!(c.src || c.text != null || c.fx)
        : target === 'music'
          ? c.lane === 'A2'
          : target === 'picture'
            ? c.lane === 'V1' || c.lane === 'V2'
            : selectedIds.includes(c.id);
    // the clips to cut (and their linked partners); pieces made by a cut stay in the set
    const ids = new Set(edl.clips.filter(pick).map((c) => c.id));
    const links = new Set(edl.clips.filter((c) => ids.has(c.id) && c.linkId).map((c) => c.linkId!));
    for (const c of edl.clips) if (c.linkId && links.has(c.linkId)) ids.add(c.id);
    if (!ids.size) {
      warnings.push(target === 'music' ? 'There’s no music on the Music lane to cut.' : target === 'selected' ? 'Select the clips to cut first.' : 'There’s nothing to cut.');
      continue;
    }
    let cuts = 0;
    for (const t of [...moments].sort((x, y) => x - y)) {
      const before = new Set(edl.clips.map((c) => c.id));
      const next = splitAt(edl, t + (a.offset ?? 0), (c) => ids.has(c.id));
      if (next === edl || next.clips.length === edl.clips.length) continue;
      for (const c of next.clips) if (!before.has(c.id)) (ids.add(c.id), changed.add(c.id));
      edl = next;
      cuts++;
    }
    for (const id of ids) if (edl.clips.some((c) => c.id === id)) changed.add(id);
    if (!cuts) warnings.push('None of the moments fall inside the clips to cut.');
  }
  return { edl, changed: [...changed], warnings };
}

/** `marker` actions: drop a timeline marker at every moment (handy for syncing by hand). */
export function applyMarkers(e: Edl, plan: EditPlan, moments: Moment[]): Edl {
  const a = plan.actions.find((x) => x.type === 'marker');
  if (!a) return e;
  const have = new Set(e.markers.map((m) => m.t.toFixed(2)));
  const add = moments
    .map((m) => ({ t: r3(Math.max(0, m.t + (a.offset ?? 0))), label: a.label ?? m.label.split(' ·')[0].slice(0, 30) }))
    .filter((m) => !have.has(m.t.toFixed(2)));
  return { ...e, markers: [...e.markers, ...add].sort((x, y) => x.t - y.t) };
}

/**
 * `speed` actions: slow motion, speed-ups and ramps. With a scope, whole clips change; at moments, the stretch
 * [moment + offset, + duration] of the picture there is cut out (with its linked sound) and changed, or the whole
 * clip under the moment when no duration is given. Returns the changed clips and the ones that want smooth slow-mo.
 */
export function applySpeed(e: Edl, plan: EditPlan, moments: number[], selectedIds: string[]): { edl: Edl; changed: string[]; smooth: string[]; warnings: string[] } {
  const warnings: string[] = [];
  const changed = new Set<string>();
  const smooth = new Set<string>();
  let edl = e;
  for (const a of plan.actions.filter((x) => x.type === 'speed')) {
    const shape: Ramp | null = a.ramp?.length ? (a.ramp as Ramp) : a.ramp_preset ? (RAMP_PRESETS.find((p) => p.id === a.ramp_preset)?.shape ?? null) : null;
    if (!shape && !a.speed) {
      warnings.push('Speed: no speed or curve given.');
      continue;
    }
    const change = (x: Edl, id: string) => (shape ? setRamp(x, id, shape) : setSpeed(x, id, a.speed!));
    const pics = (x: Edl) => x.clips.filter((c) => (c.lane === 'V1' || c.lane === 'V2') && c.src);
    const scope = a.scope && a.scope !== 'at_moments' ? a.scope : null;
    if (scope || !moments.length) {
      const anchor = pics(edl).find((c) => selectedIds.includes(c.id)) ?? pics(edl).find((c) => c.lane === 'V1' && moments[0] != null && moments[0] >= c.start && moments[0] < clipEnd(c)) ?? null;
      const targets = scopeTargets(edl, scope ?? 'selected', selectedIds, anchor);
      // from the last one back, so ripples don't move the ones still to do
      for (const c of [...targets].sort((x, y) => y.start - x.start)) {
        edl = change(edl, c.id);
        changed.add(c.id);
        if (a.smooth) smooth.add(c.id);
      }
      if (!targets.length) warnings.push('Speed: no clip to change (select one, or put the playhead on it).');
      continue;
    }
    for (const t of [...moments].sort((x, y) => y - x)) {
      const c = ['V2', 'V1'].map((l) => edl.clips.find((x) => x.lane === l && x.src && t >= x.start - 1e-3 && t < clipEnd(x))).find(Boolean);
      if (!c) {
        warnings.push(`Speed: no video at ${t.toFixed(1)} s.`);
        continue;
      }
      let id = c.id;
      if (a.duration) {
        const from = Math.max(c.start, t + (a.offset ?? -0.5));
        const to = Math.min(clipEnd(c), from + a.duration);
        const linked = new Set(edl.clips.filter((x) => x.id === c.id || (c.linkId && x.linkId === c.linkId)).map((x) => x.id));
        const before = new Set(edl.clips.map((x) => x.id));
        edl = splitAt(edl, to, (x) => linked.has(x.id));
        edl = splitAt(edl, from, (x) => linked.has(x.id));
        // the middle piece: the picture clip that now starts at `from`
        const mid = edl.clips.find((x) => x.lane === c.lane && Math.abs(x.start - from) < 1e-3 && (x.id === c.id || !before.has(x.id)));
        if (!mid) continue;
        id = mid.id;
      }
      edl = change(edl, id);
      changed.add(id);
      if (a.smooth) smooth.add(id);
    }
  }
  return { edl, changed: [...changed], smooth: [...smooth], warnings };
}
