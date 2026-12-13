/** A Graphics-track clip's motion graphic, with the clip's own transform / opacity (keyframes too) on top. */
import { transformAt } from './anim';
import type { Clip } from './edl';
import { drawMg, type MgCtx, type MgImages } from './mg';

export function drawMgClip(g: MgCtx, c: Clip, rel: number, W: number, H: number, images?: MgImages) {
  if (!c.mg) return;
  const tr = transformAt(c, rel);
  if (tr.opacity <= 0.001) return;
  g.save();
  g.globalAlpha = tr.opacity;
  // moves / scales / turns the whole graphic about the frame centre
  g.translate(W / 2 + tr.x * W, H / 2 + tr.y * H);
  if (tr.rotation) g.rotate((tr.rotation * Math.PI) / 180);
  if (tr.scale !== 1) g.scale(tr.scale, tr.scale);
  g.translate(-W / 2, -H / 2);
  drawMg(g, c.mg, rel, c.duration, W, H, images);
  g.restore();
}
