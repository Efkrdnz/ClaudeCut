/**
 * Presets: reusable transitions, colour looks, text styles and AI recipes (a saved AI command + its plan).
 * Stored in the app's database; transitions are also copied into the clips that use them, so a project
 * never depends on a preset still existing.
 */
import { z } from 'zod';
import { MgSchema } from './mg';
import { CurvesSchema, ColorAdjustSchema, HslSchema, LutRefSchema, TransDefSchema, VignetteSchema, WheelsSchema, type Curve, type TransDef, type TransSide } from './fx';

export const PRESET_KINDS = ['transition', 'look', 'text', 'recipe', 'graphic'] as const;
export type PresetKind = (typeof PRESET_KINDS)[number];

export const PresetDataSchemas = {
  transition: z.object({ def: TransDefSchema, duration: z.number().min(0.1).max(5).default(0.6) }),
  look: z.object({
    grade: z.object({ color: ColorAdjustSchema, curves: CurvesSchema, vignette: VignetteSchema, wheels: WheelsSchema, hsl: HslSchema, lut: LutRefSchema }).partial(),
  }),
  text: z.object({ textStyle: z.record(z.string(), z.unknown()) }),
  recipe: z.object({ command: z.string().max(1000), plan: z.record(z.string(), z.unknown()) }),
  graphic: z.object({ mg: MgSchema, duration: z.number().min(0.3).max(600).default(4) }),
} satisfies Record<PresetKind, z.ZodTypeAny>;

export interface Preset<K extends PresetKind = PresetKind> {
  id: string;
  kind: K;
  name: string;
  data: z.infer<(typeof PresetDataSchemas)[K]>;
  source: 'user' | 'ai';
  created_at: string;
}

const IDENTITY: Record<keyof Omit<TransSide, 'wipe'>, number> = { alpha: 1, x: 0, y: 0, scale: 1, rotation: 0, blur: 0, rgb: 0, glitch: 0, iris: 1 };
const LIMITS: Record<keyof Omit<TransSide, 'wipe'>, [number, number]> = { alpha: [0, 1], x: [-3, 3], y: [-3, 3], scale: [0.02, 8], rotation: [-1440, 1440], blur: [0, 1], rgb: [0, 1], glitch: [0, 1], iris: [0, 1.2] };

/**
 * Make a transition safe and seamless: values in range, points in order, and each side ending (incoming) or
 * starting (outgoing) exactly at the clip's normal look, so nothing jumps when the transition ends or begins.
 */
export function sanitizeTransDef(raw: unknown): TransDef {
  const def = TransDefSchema.parse(raw);
  const fix = (s: TransSide, side: 'in' | 'out'): TransSide => {
    const out: TransSide = {};
    for (const k of Object.keys(IDENTITY) as (keyof typeof IDENTITY)[]) {
      const c = s[k];
      if (!c?.length) continue;
      const [lo, hi] = LIMITS[k];
      let keys: Curve = [...c].map(([p, v]) => [Math.max(0, Math.min(1, p)), Math.max(lo, Math.min(hi, v))] as [number, number]).sort((a, b) => a[0] - b[0]);
      const id = IDENTITY[k];
      const near = (v: number) => Math.abs(v - id) < 1e-3 || (k === 'rotation' && Math.abs(((v % 360) + 360) % 360) < 1e-3);
      if (side === 'in' && !near(keys[keys.length - 1][1])) keys = [...keys, [1, id]];
      if (side === 'out' && !near(keys[0][1])) keys = [[0, id], ...keys];
      if (keys.every(([, v]) => near(v))) continue; // does nothing
      out[k] = keys.slice(0, 24);
    }
    if (s.wipe?.keys.length) {
      let keys: Curve = [...s.wipe.keys].map(([p, v]) => [Math.max(0, Math.min(1, p)), Math.max(0, Math.min(1, v))] as [number, number]).sort((a, b) => a[0] - b[0]);
      if (side === 'in' && keys[keys.length - 1][1] < 1) keys = [...keys, [1, 1]];
      if (side === 'out' && keys[0][1] < 1) keys = [[0, 1], ...keys];
      out.wipe = { dir: s.wipe.dir, keys };
    }
    return out;
  };
  const flash = def.flash && def.flash.keys.some(([, v]) => v > 0.01) ? { color: /^#[0-9a-f]{6}$/i.test(def.flash.color) ? def.flash.color : '#ffffff', keys: def.flash.keys.map(([p, v]) => [Math.max(0, Math.min(1, p)), Math.max(0, Math.min(1, v))] as [number, number]).sort((a, b) => a[0] - b[0]) } : undefined;
  const fd = flash ? { ...flash, keys: [...(flash.keys[0][0] > 0 || flash.keys[0][1] > 0 ? [[0, 0] as [number, number]] : []), ...flash.keys, ...(flash.keys[flash.keys.length - 1][1] > 0 ? [[1, 0] as [number, number]] : [])] } : undefined;
  return { name: def.name.slice(0, 40) || 'Custom', ease: def.ease, overlap: def.overlap, in: fix(def.in, 'in'), out: fix(def.out, 'out'), ...(fd ? { flash: fd } : {}) };
}
