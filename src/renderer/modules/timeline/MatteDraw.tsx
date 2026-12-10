/**
 * Garbage matte drawing on the preview: drag a rectangle / ellipse, or click polygon points (double-click or
 * Enter to finish, Esc to cancel). What you draw on screen is turned into source fractions through the inverse
 * of the clip's framing (crop, fit, position, scale, rotation), so the shape stays on the footage.
 * In edit mode the points have handles: drag one (or a shape's centre to move all of it). On an animated
 * shape that sets a keyframe at the playhead, which is how rotoscoping by hand works.
 */
import { useEffect, useState } from 'react';
import { updateClip, type Clip } from '@shared/edl';
import { frameMap } from '@shared/track';
import { setShapeAt, shapeAt, shapeKeyAt, untrack, type MatteShape } from '@shared/matte';
import { apply, preview, useEdl } from '../../lib/edlStore';
import { stopMatte, useMatteUi } from '../../lib/fxUi';
import { mediaSize } from './Preview';

type Pt = [number, number];

/** Output-frame fraction ↔ source fraction for a clip at clip time rel. */
function mapper(c: Clip, rel: number, out: { w: number; h: number }) {
  const src = mediaSize(c.src!);
  if (!src.w || !src.h) return null;
  const fm = frameMap(c, rel, src, out);
  const [a, b, tx, cc, d, ty] = fm.m;
  const det = a * d - b * cc || 1e-12;
  return {
    toSrc: ([x, y]: Pt): Pt => {
      const X = x * out.w - tx;
      const Y = y * out.h - ty;
      return [+((d * X - b * Y) / det / src.w).toFixed(4), +((-cc * X + a * Y) / det / src.h).toFixed(4)];
    },
    toOut: ([u, v]: Pt): Pt => [(a * u * src.w + b * v * src.h + tx) / out.w, (cc * u * src.w + d * v * src.h + ty) / out.h],
  };
}

/** The shape's outline as output-frame fraction points. */
function outline(sh: MatteShape, toOut: (p: Pt) => Pt): Pt[] {
  if (sh.kind === 'poly') return sh.pts.map(toOut);
  const [[x0, y0], [x1, y1]] = sh.pts;
  if (sh.kind === 'rect')
    return (
      [
        [x0, y0],
        [x1, y0],
        [x1, y1],
        [x0, y1],
      ] as Pt[]
    ).map(toOut);
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  return Array.from({ length: 48 }, (_, i) => toOut([cx + ((x1 - x0) / 2) * Math.cos((i / 48) * Math.PI * 2), cy + ((y1 - y0) / 2) * Math.sin((i / 48) * Math.PI * 2)]));
}

const COLOR: Record<MatteShape['mode'], string> = { keep: '#3fd07a', remove: '#ff5a5a', protect: '#5ab0ff' };

export function MatteOverlay() {
  const ui = useMatteUi();
  const live = useEdl((s) => s.live);
  const sel = useEdl((s) => s.selection);
  const t = useEdl((s) => s.playhead);
  const playing = useEdl((s) => s.playing);
  const [drag, setDrag] = useState<{ a: Pt; b: Pt } | null>(null);
  const [poly, setPoly] = useState<Pt[]>([]);
  const [hover, setHover] = useState<Pt | null>(null);
  const id = ui.clipId ?? sel[0];
  const c = live?.clips.find((x) => x.id === id && x.src);
  const drawing = !!ui.clipId && !!c;
  useEffect(() => {
    setPoly([]);
    setDrag(null);
  }, [ui.clipId, ui.kind]);
  const finish = (pts: Pt[]) => {
    if (!c || !live) return;
    const m = mapper(c, Math.max(0, Math.min(c.duration, t - c.start)), { w: live.width, h: live.height });
    if (!m) return;
    const shape: MatteShape = { kind: ui.kind, mode: ui.mode, pts: pts.map(m.toSrc) };
    apply((e) => {
      const cur = e.clips.find((x) => x.id === c.id);
      if (!cur) return e;
      const mt = cur.matte ?? { shapes: [], feather: 0.01 };
      return updateClip(e, c.id, { ...cur, matte: { ...mt, shapes: [...mt.shapes, shape].slice(-16) } });
    }, `Matte: ${ui.mode} ${ui.kind}`);
    setPoly([]);
    stopMatte();
  };
  useEffect(() => {
    if (!drawing) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPoly([]);
        stopMatte();
      }
      if (e.key === 'Enter' && ui.kind === 'poly' && poly.length >= 3) finish(poly);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  if (!c || !live || (playing && !drawing)) return null;
  const m = mapper(c, Math.max(0, Math.min(c.duration, t - c.start)), { w: live.width, h: live.height });
  if (!m) return null;
  const shapes = c.matte?.shapes ?? [];
  if (!drawing && !shapes.length) return null;
  const rel = Math.max(0, Math.min(c.duration, t - c.start));
  const editing = !drawing && ui.editing === c.id;
  // drag handle k of shape i (k = -1: the whole shape)
  const grab = (e: React.PointerEvent, i: number, k: number) => {
    e.stopPropagation();
    e.preventDefault();
    const box = ((e.currentTarget as HTMLElement).closest('[data-testid="matte-overlay"]') as HTMLElement).getBoundingClientRect();
    const at = (ev: PointerEvent | React.PointerEvent): Pt => m.toSrc([(ev.clientX - box.left) / box.width, (ev.clientY - box.top) / box.height]);
    const p0 = at(e);
    const shown0 = shapeAt(shapes[i], rel).pts;
    const next = (ev: PointerEvent) => (ed: typeof live) => {
      const cur = ed.clips.find((x) => x.id === c.id);
      const sh = cur?.matte?.shapes[i];
      if (!cur?.matte || !sh) return ed;
      const p = at(ev);
      const shown = shown0.map((q, j) => (k < 0 || j === k ? ([q[0] + p[0] - p0[0], q[1] + p[1] - p0[1]] as Pt) : q));
      const shapes2 = cur.matte.shapes.map((x, j) => (j === i ? setShapeAt(x, rel, untrack(x, rel, shown)) : x));
      return updateClip(ed, c.id, { ...cur, matte: { ...cur.matte, shapes: shapes2 } });
    };
    let moved = false;
    const onMove = (ev: PointerEvent) => {
      moved = true;
      preview(next(ev));
    };
    const onUp = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      if (moved) apply(next(ev), shapes[i].keys?.length ? 'Matte keyframe' : 'Move matte point');
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };
  const norm = (e: React.PointerEvent | React.MouseEvent): Pt => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    return [Math.max(-0.2, Math.min(1.2, (e.clientX - r.left) / r.width)), Math.max(-0.2, Math.min(1.2, (e.clientY - r.top) / r.height))];
  };
  const pts = (p: Pt[]) => p.map(([x, y]) => `${(x * 100).toFixed(2)},${(y * 100).toFixed(2)}`).join(' ');
  return (
    <div
      className={drawing ? 'absolute inset-0 z-20 cursor-crosshair' : 'pointer-events-none absolute inset-0'}
      data-testid="matte-overlay"
      onPointerDown={(e) => {
        if (!drawing || ui.kind === 'poly') return;
        (e.target as HTMLElement).setPointerCapture(e.pointerId);
        const p = norm(e);
        setDrag({ a: p, b: p });
      }}
      onPointerMove={(e) => {
        if (drag) setDrag({ ...drag, b: norm(e) });
        else if (drawing && ui.kind === 'poly') setHover(norm(e));
      }}
      onPointerUp={() => {
        if (!drag) return;
        const { a, b } = drag;
        setDrag(null);
        if (Math.abs(a[0] - b[0]) > 0.01 && Math.abs(a[1] - b[1]) > 0.01) finish([a, b]);
      }}
      onClick={(e) => {
        if (!drawing || ui.kind !== 'poly' || e.detail > 1) return;
        setPoly([...poly, norm(e)]);
      }}
      onDoubleClick={() => drawing && ui.kind === 'poly' && poly.length >= 3 && finish(poly)}
    >
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="pointer-events-none absolute inset-0 h-full w-full overflow-visible">
        {shapes.map((sh, i) => (
          <polygon key={i} points={pts(outline(shapeAt(sh, rel), m.toOut))} fill={`${COLOR[sh.mode]}22`} stroke={COLOR[sh.mode]} strokeWidth={0.35} strokeDasharray="1.2 0.8" vectorEffect="non-scaling-stroke" />
        ))}
        {drag &&
          (ui.kind === 'rect' ? (
            <rect x={Math.min(drag.a[0], drag.b[0]) * 100} y={Math.min(drag.a[1], drag.b[1]) * 100} width={Math.abs(drag.b[0] - drag.a[0]) * 100} height={Math.abs(drag.b[1] - drag.a[1]) * 100} fill={`${COLOR[ui.mode]}33`} stroke={COLOR[ui.mode]} strokeWidth={0.4} />
          ) : (
            <ellipse cx={((drag.a[0] + drag.b[0]) / 2) * 100} cy={((drag.a[1] + drag.b[1]) / 2) * 100} rx={(Math.abs(drag.b[0] - drag.a[0]) / 2) * 100} ry={(Math.abs(drag.b[1] - drag.a[1]) / 2) * 100} fill={`${COLOR[ui.mode]}33`} stroke={COLOR[ui.mode]} strokeWidth={0.4} />
          ))}
        {poly.length > 0 && <polyline points={pts([...poly, ...(hover ? [hover] : [])])} fill={`${COLOR[ui.mode]}22`} stroke={COLOR[ui.mode]} strokeWidth={0.4} />}
      </svg>
      {editing &&
        shapes.map((sh0, i) => {
          const sh = shapeAt(sh0, rel);
          const ps = sh.pts.map(m.toOut);
          const ctr = ps.reduce((a, p) => [a[0] + p[0] / ps.length, a[1] + p[1] / ps.length] as Pt, [0, 0] as Pt);
          const keyed = shapeKeyAt(sh0, rel);
          return (
            <div key={i}>
              {ps.map(([x, y], k) => (
                <div
                  key={k}
                  onPointerDown={(e) => grab(e, i, k)}
                  className="pointer-events-auto absolute z-20 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 cursor-move rounded-full border border-black/70"
                  style={{ left: `${x * 100}%`, top: `${y * 100}%`, background: keyed ? '#ffcc33' : COLOR[sh0.mode] }}
                  data-testid={`matte-pt-${i}-${k}`}
                />
              ))}
              <div
                onPointerDown={(e) => grab(e, i, -1)}
                title="Drag to move the whole shape"
                className="pointer-events-auto absolute z-20 grid h-4 w-4 -translate-x-1/2 -translate-y-1/2 cursor-move place-items-center rounded-full border border-black/70 bg-black/60 text-[9px] text-white"
                style={{ left: `${ctr[0] * 100}%`, top: `${ctr[1] * 100}%` }}
                data-testid={`matte-move-${i}`}
              >
                ✥
              </div>
            </div>
          );
        })}
      {drawing && (
        <div className="pointer-events-none absolute inset-x-2 top-2 rounded-[6px] bg-black/75 px-2 py-1.5 text-center text-[12px] font-semibold" style={{ color: COLOR[ui.mode] }}>
          {ui.kind === 'poly' ? 'Click the points of the shape · double-click or Enter to finish · Esc to cancel' : `Drag a ${ui.kind === 'rect' ? 'rectangle' : 'ellipse'} on the video · Esc to cancel`} (
          {ui.mode === 'keep' ? 'keep only inside' : ui.mode === 'remove' ? 'remove inside' : 'protect from the green screen'})
        </div>
      )}
    </div>
  );
}
