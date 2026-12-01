/**
 * AI edit commands: the plan Claude returns, how triggers resolve to moments, and how a plan +
 * the moments you approved become clips (one group, one undo step).
 */
import { findOccurrences, type TWord } from './align';
import { newId, r3, type Clip } from './edl';
import type { Fx, Region } from './fx';

export type TriggerKind = 'phrase' | 'markers' | 'times' | 'playhead' | 'selection' | 'every';
export type ActionType = 'sticker' | 'text' | 'counter' | 'sfx' | 'flash' | 'zoom' | 'shake';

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
  anim?: 'pop' | 'float' | 'none';
  at_region?: boolean; // place on / around the drawn region
  // counter
  prefix?: string;
  start_value?: number;
  step?: number;
  counter_from?: 'beginning' | 'first';
  // sfx
  sound?: string;
  gain?: number;
  // flash
  count?: number;
  opacity?: number;
  // zoom / shake
  scale?: number;
  intensity?: number;
}

export interface EditPlan {
  understood: string; // one sentence: what ARK will do
  trigger: { kind: TriggerKind; phrase?: string; at?: 'start' | 'end'; times?: number[]; interval?: number; from?: number; to?: number };
  needs_region: boolean;
  region_prompt: string; // e.g. "Drag a box around the obsidian towers"
  actions: EditAction[];
  notes: string[]; // caveats shown to the user
}

export interface Moment {
  t: number;
  label: string;
}

export interface TriggerContext {
  words: TWord[]; // timeline-time words
  markers: { t: number; label: string }[];
  playhead: number;
  selection: { start: number; end: number } | null;
  duration: number;
}

/** Turn a trigger into concrete moments on the timeline. */
export function resolveTrigger(trig: EditPlan['trigger'], ctx: TriggerContext): Moment[] {
  const clamp = (t: number) => Math.max(0, Math.min(ctx.duration, t));
  switch (trig.kind) {
    case 'phrase': {
      if (!trig.phrase || !ctx.words.length) return [];
      return findOccurrences(trig.phrase, ctx.words, 0.6)
        .sort((a, b) => a.from - b.from)
        .map((o) => {
          const said = ctx.words.slice(o.from, o.to);
          return { t: r3(trig.at === 'end' ? said[said.length - 1].end : said[0].start), label: `“${said.map((w) => w.w).join(' ')}”` };
        });
    }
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

const DEFAULT_DUR: Record<ActionType, number> = { sticker: 1.2, text: 1.5, counter: 0, sfx: 0, flash: 0.8, zoom: 0.8, shake: 0.5 };
const SFX_LEN: Record<string, number> = { whoosh: 0.6, pop: 0.09, hit: 0.5, riser: 1.2, bing: 0.6, ding: 0.9, coin: 0.43, boom: 0.9 };

export interface BuildContext {
  region: Region | null;
  duration: number; // timeline length
  icon: (icon: string) => string | null; // emoji / asset id → image URL
  sfxUrl: (name: string) => string;
  sfxNames: string[];
}

/** Plan + approved moments → clips (all sharing one group id). */
export function buildFxClips(plan: EditPlan, moments: number[], b: BuildContext): { clips: Clip[]; group: string; warnings: string[] } {
  const group = newId();
  const clips: Clip[] = [];
  const warnings: string[] = [];
  const ts = [...moments].sort((x, y) => x - y);
  const rc = b.region ? { x: b.region.x + b.region.w / 2, y: b.region.y + b.region.h / 2 } : null;
  const place = (a: EditAction, dx = 0.5, dy = 0.5) => (a.at_region && rc ? { x: rc.x, y: Math.max(0.04, b.region!.y - 0.03) } : { x: a.x ?? dx, y: a.y ?? dy });
  const fx = (start: number, duration: number, f: Fx, name: string): Clip => ({ id: newId(), lane: 'X1', start: r3(Math.max(0, start)), duration: r3(Math.max(0.05, duration)), fx: f, group, name });

  for (const a of plan.actions) {
    const off = a.offset ?? 0;
    const dur = a.duration ?? DEFAULT_DUR[a.type];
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
    for (const t of ts) {
      const at = t + off;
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
        const p = place(a);
        clips.push(fx(at, dur, { type: 'sticker', image: img, x: p.x, y: p.y, size: a.size ?? 0.09, anim: a.anim ?? 'float', label: a.label || undefined }, `Sticker${a.label ? ` ${a.label}` : ''}`));
      } else if (a.type === 'text') {
        const p = place(a, 0.5, 0.3);
        clips.push(fx(at, dur, { type: 'text', text: a.text ?? '', x: p.x, y: p.y, size: a.size ?? 90, color: a.color ?? '#ffffff', anim: a.anim ?? 'pop' }, `Text ${a.text ?? ''}`));
      } else if (a.type === 'flash') {
        if (a.at_region && !b.region) warnings.push('No region drawn, so the flash covers the whole frame.');
        clips.push(
          fx(at, dur, { type: 'flash', color: a.color ?? '#ff2a2a', opacity: a.opacity ?? 0.45, count: a.count ?? 2, region: a.at_region ? b.region : null }, `Flash ×${a.count ?? 2}`),
        );
      } else if (a.type === 'zoom') {
        const p = a.at_region && rc ? rc : { x: a.x ?? 0.5, y: a.y ?? 0.5 };
        clips.push(fx(at, dur, { type: 'zoom', scale: a.scale ?? 1.25, x: p.x, y: p.y }, `Zoom ${a.scale ?? 1.25}×`));
      } else if (a.type === 'shake') {
        clips.push(fx(at, dur, { type: 'shake', intensity: a.intensity ?? 0.015 }, 'Shake'));
      }
    }
  }
  return { clips, group, warnings: [...new Set(warnings)] };
}
