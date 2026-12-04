/**
 * Picture effects on the Effects lane (X1): while the clip is on the timeline, the picture underneath gets the
 * effect. The preview (canvas / WebGL) and the export (ffmpeg) use the same parameters.
 */
export const VFX = [
  { id: 'glitch', label: 'Glitch', hint: 'Strips jump sideways with colour fringes' },
  { id: 'rgb', label: 'RGB split', hint: 'Red and blue slide apart' },
  { id: 'vhs', label: 'VHS', hint: 'Old tape: colour bleed, scanlines, noise' },
  { id: 'grain', label: 'Film grain', hint: 'Moving film noise' },
  { id: 'blur', label: 'Blur', hint: 'Soft focus' },
  { id: 'pixelate', label: 'Pixelate', hint: 'Big square pixels' },
  { id: 'bw', label: 'Black & white', hint: 'Drains the colour' },
  { id: 'invert', label: 'Invert', hint: 'Negative colours' },
  { id: 'strobe', label: 'Strobe', hint: 'White flashes, 8 a second' },
  { id: 'mirror', label: 'Mirror', hint: 'Left half mirrored onto the right' },
] as const;
export type VfxKind = (typeof VFX)[number]['id'];
export const VFX_IDS = VFX.map((v) => v.id) as [VfxKind, ...VfxKind[]];

/** Pixel block size (output pixels) for pixelate at amount a. */
export const pixelBlock = (a: number, W: number) => Math.max(2, Math.round((0.01 + 0.07 * a) * W));
/** Blur radius (fraction of the width) at amount a. */
export const VFX_BLUR = 0.02;
export const STROBE_HZ = 8;
/** Glitch pattern number at clip time rel (changes 20 times a second). */
export const vfxTick = (rel: number) => Math.floor(Math.max(0, rel) * 20 + 1e-6);
/** VHS scanlines down the frame. */
export const VHS_LINES = 360;
