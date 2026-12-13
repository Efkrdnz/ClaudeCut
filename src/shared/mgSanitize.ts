/** Make a graphic from Claude (or anywhere) safe to keep: known fonts and types, values in range, unique ids. */
import { MG_ANIMS, MG_EASES, MG_FONT_FILES, MG_LOOPS, MG_PROPS, MgSchema, type Mg } from './mg';

const clamp = (v: unknown, lo: number, hi: number, d?: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : d);
const pick = <T extends string>(v: unknown, list: readonly T[], d?: T) => (list.includes(v as T) ? (v as T) : d);
const FONTS = Object.keys(MG_FONT_FILES);
const font = (f: unknown) => {
  if (typeof f !== 'string') return undefined;
  return FONTS.find((x) => x.toLowerCase() === f.toLowerCase()) ?? FONTS.find((x) => f.toLowerCase().includes(x.toLowerCase().split(' ')[0])) ?? 'Inter ExtraBold';
};
const colour = (c: unknown) => (typeof c === 'string' && c.length <= 40 ? c : undefined);

function anim(a: any) {
  if (!a || typeof a !== 'object') return undefined;
  const type = pick(a.type, MG_ANIMS);
  if (!type) return undefined;
  return {
    type,
    dur: clamp(a.dur, 0.05, 5, 0.45),
    delay: clamp(a.delay, 0, 30, 0),
    ease: pick(a.ease, MG_EASES),
    by: pick(a.by, ['whole', 'word', 'letter'] as const, 'whole'),
    stagger: clamp(a.stagger, 0, 1, 0.04),
    dist: clamp(a.dist, 0, 2),
  };
}

export function sanitizeMg(raw: unknown): Mg {
  const r = (raw && typeof raw === 'object' ? raw : {}) as any;
  const seen = new Set<string>();
  const layers = (Array.isArray(r.layers) ? r.layers : [])
    .filter((l: any) => l && typeof l === 'object' && ['text', 'rect', 'ellipse', 'poly'].includes(l.type))
    .slice(0, 40)
    .map((l: any, i: number) => {
      let id = String(l.id ?? `l${i}`).slice(0, 40) || `l${i}`;
      while (seen.has(id)) id = `${id}_${i}`;
      seen.add(id);
      const kf = l.kf && typeof l.kf === 'object' ? Object.fromEntries(MG_PROPS.filter((p) => Array.isArray(l.kf[p])).map((p) => [p, l.kf[p].filter((k: any) => Number.isFinite(k?.t) && Number.isFinite(k?.v)).slice(0, 200).map((k: any) => ({ t: Math.max(0, k.t), v: k.v, e: pick(k.e, MG_EASES) }))])) : undefined;
      return {
        id,
        name: typeof l.name === 'string' ? l.name.slice(0, 60) : undefined,
        type: l.type,
        x: clamp(l.x, -2, 3, 0.5),
        y: clamp(l.y, -2, 3, 0.5),
        ox: clamp(l.ox, -5, 5),
        anchor: pick(l.anchor, ['left', 'center', 'right'] as const, 'center'),
        w: clamp(l.w, 0, 10, 0.2),
        h: clamp(l.h, 0, 10, 0.1),
        text: l.type === 'text' ? String(l.text ?? '').slice(0, 400) : undefined,
        font: l.type === 'text' ? (font(l.font) ?? 'Inter ExtraBold') : undefined,
        size: l.type === 'text' ? clamp(l.size, 0.005, 2, 0.05) : undefined,
        spacing: clamp(l.spacing, -0.5, 2),
        upper: typeof l.upper === 'boolean' ? l.upper : undefined,
        fill: colour(l.fill),
        stroke: l.stroke && colour(l.stroke.color) ? { color: l.stroke.color, width: clamp(l.stroke.width, 0, 0.2, 0.004)! } : undefined,
        radius: clamp(l.radius, 0, 2),
        shadow: l.shadow && colour(l.shadow.color) ? { color: l.shadow.color, blur: clamp(l.shadow.blur, 0, 0.3, 0.01)!, x: clamp(l.shadow.x, -0.3, 0.3, 0)!, y: clamp(l.shadow.y, -0.3, 0.3, 0)! } : undefined,
        pts: l.type === 'poly' && Array.isArray(l.pts) ? l.pts.filter((p: any) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1])).slice(0, 64).map((p: any) => [p[0], p[1]] as [number, number]) : undefined,
        opacity: clamp(l.opacity, 0, 1, 1),
        rotation: clamp(l.rotation, -3600, 3600, 0),
        scale: clamp(l.scale, 0, 20, 1),
        row: typeof l.row === 'string' ? l.row.slice(0, 40) : undefined,
        col: typeof l.col === 'string' ? l.col.slice(0, 40) : undefined,
        gap: clamp(l.gap, 0, 1),
        wrap: Array.isArray(l.wrap) ? l.wrap.filter((x: unknown) => typeof x === 'string').slice(0, 20) : undefined,
        pad: clamp(l.pad, 0, 1),
        pin: typeof l.pin === 'string' ? l.pin.slice(0, 40) : undefined,
        start: clamp(l.start, 0, 3600, 0),
        end: clamp(l.end, 0, 3600, 0),
        dur: clamp(l.dur, 0.05, 3600),
        in: anim(l.in),
        out: anim(l.out),
        loop: l.loop && pick(l.loop.type, MG_LOOPS) ? { type: l.loop.type, speed: clamp(l.loop.speed, 0, 20, 1)!, amount: clamp(l.loop.amount, 0, 2, 0.05)! } : undefined,
        count: l.count && Number.isFinite(l.count.from) && Number.isFinite(l.count.to) ? { from: l.count.from, to: l.count.to, dur: clamp(l.count.dur, 0, 60, 1)!, decimals: Math.round(clamp(l.count.decimals, 0, 3, 0)!), delay: clamp(l.count.delay, 0, 60, 0)!, param: typeof l.count.param === 'string' ? l.count.param.slice(0, 40) : undefined } : undefined,
        kf: kf && Object.keys(kf).length ? kf : undefined,
      };
    });
  const params = r.params && typeof r.params === 'object' ? Object.fromEntries(Object.entries(r.params).slice(0, 20).map(([k, v]) => [k.replace(/\W/g, '').slice(0, 40), String(v).slice(0, 200)]).filter(([k]) => k)) : undefined;
  const strip = (o: object) => JSON.parse(JSON.stringify(o)); // drops undefined
  return MgSchema.parse(strip({ name: typeof r.name === 'string' ? r.name.slice(0, 80) : undefined, params, layers }));
}
