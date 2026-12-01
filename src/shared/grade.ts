/** Everything colour on a clip (or an adjustment layer), in one place. */
import type { Clip } from './edl';
import { hslNeutral, type Hsl, type Wheels } from './lut';
import type { ColorAdjust, Curves, Vignette } from './color';

export interface Grade {
  color?: ColorAdjust;
  curves?: Curves;
  vignette?: Vignette;
  wheels?: Wheels;
  hsl?: Hsl;
  lut?: { src: string; name?: string; intensity: number };
}
export function gradeOf(c: Clip): Grade {
  const f = c.fx?.type === 'adjust' ? c.fx : c;
  return { color: f.color, curves: f.curves, vignette: f.vignette, wheels: f.wheels, hsl: f.hsl, lut: f.lut };
}
/** Write grade fields back where they live (clip or adjustment layer). */
export function withGrade(c: Clip, g: Partial<Grade>): Clip {
  if (c.fx?.type === 'adjust') return { ...c, fx: { ...c.fx, ...g, color: g.color ?? c.fx.color } };
  return { ...c, ...g };
}
/** Needs the 3D LUT stage (HSL bands or an imported LUT). */
export const needs3d = (g: Grade) => !hslNeutral(g.hsl) || (!!g.lut && g.lut.intensity > 0.001);
/** Key identifying the baked 3D table for this grade. */
export const lut3dKey = (g: Grade) => JSON.stringify([g.hsl ?? null, g.lut?.src ?? null, g.lut ? Math.round(g.lut.intensity * 1000) : 0]);
