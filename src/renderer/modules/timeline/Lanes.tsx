import { useEffect, useRef, useState } from 'react';
import { Eye, EyeOff, Lock, Unlock, Volume2, VolumeX } from 'lucide-react';
import { addClips, clipEnd, deleteClips, OVERLAY_LANES, srcAt, srcSpan, edlDuration, LANE_INFO, moveClip, moveMany, newId, setLane, slipClip, snapTime, splitAt, trimClip, type Clip, type Edl, type LaneId } from '@shared/edl';
import { keyTimes } from '@shared/anim';
import { api } from '../../lib/api';
import { FX_LABEL } from '@shared/fx';
import { apply, cancelPreview, preview, select, setPlayhead, setPlaying, setZoom, useEdl } from '../../lib/edlStore';
import { cx } from '../../ui';
import { useQueryClient } from '@tanstack/react-query';
import { useUi } from '../../lib/store';
import { ASSET_MIME, importFiles, putOnTimeline } from './ProjectPanel';

const HEADER_W = 150;
const RULER_H = 24;
/** While a clip is dragged, track layout is frozen as it was when the drag started (else rows resize under the pointer). */
let layoutHold: Edl | null = null;
/** Overlay tracks: the ones in use plus one empty one to put the next overlay on. */
function showLane(e: Edl, id: LaneId) {
  const i = (OVERLAY_LANES as readonly string[]).indexOf(id);
  if (i < 0) return true;
  const top = Math.max(-1, ...OVERLAY_LANES.map((l, j) => (e.clips.some((c) => c.lane === l) ? j : -1)));
  return i <= top + 1;
}
const laneH = (id: LaneId) => (LANE_INFO[id].kind === 'video' ? 46 : LANE_INFO[id].kind === 'audio' ? 40 : 30);

const peakCache = new Map<string, Promise<{ rate: number; peaks: number[] }>>();
const getPeaks = (src: string) => {
  let p = peakCache.get(src);
  if (!p) {
    p = api.peaks(src).catch(() => ({ rate: 100, peaks: [] }));
    peakCache.set(src, p);
  }
  return p;
};

/**
 * The red playhead line. Its own component so playback (60 playhead updates a second) moves just this line
 * instead of re-rendering every track and clip.
 */
function PlayheadLine({ zoom }: { zoom: number }) {
  const playhead = useEdl((s) => s.playhead);
  return (
    <div className="pointer-events-none absolute bottom-0 top-0 z-30 w-px bg-rec will-change-transform" style={{ left: HEADER_W, transform: `translateX(${playhead * zoom}px)` }}>
      <div className="absolute -left-[5px] top-0 h-0 w-0 border-x-[5px] border-t-[8px] border-x-transparent border-t-rec" />
    </div>
  );
}

export function Lanes() {
  const live = useEdl((s) => s.live);
  const zoom = useEdl((s) => s.zoom);
  const scroller = useRef<HTMLDivElement>(null);
  useEdl((s) => s.tool);
  const [dropAt, setDropAt] = useState<{ lane: LaneId | null; t: number } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const projectId = useUi((s) => s.projectId);
  const qc = useQueryClient();
  useEffect(() => {
    if (!note) return;
    const id = setTimeout(() => setNote(null), 3500);
    return () => clearTimeout(id);
  }, [note]);
  if (!live) return null;
  const dur = edlDuration(live);
  const width = Math.max(800, (dur + 8) * zoom);

  const timeAt = (clientX: number) => {
    const el = scroller.current!;
    const r = el.getBoundingClientRect();
    return Math.max(0, (clientX - r.left - HEADER_W + el.scrollLeft) / zoom);
  };

  // Ctrl/⌘ + wheel zooms around the pointer
  const onWheel = (ev: React.WheelEvent) => {
    if (!(ev.ctrlKey || ev.metaKey)) return;
    ev.preventDefault();
    const t = timeAt(ev.clientX);
    const nz = Math.max(8, Math.min(600, zoom * (ev.deltaY < 0 ? 1.15 : 1 / 1.15)));
    setZoom(nz);
    requestAnimationFrame(() => {
      const el = scroller.current!;
      const r = el.getBoundingClientRect();
      el.scrollLeft = t * nz - (ev.clientX - r.left - HEADER_W);
    });
  };

  // Media dropped from the bin (or files from the desktop): onto the track and time under the pointer
  const dropTarget = (ev: React.DragEvent) => {
    const hit = document.elementsFromPoint(ev.clientX, ev.clientY).find((n) => (n as HTMLElement).dataset?.lane) as HTMLElement | undefined;
    const ph = useEdl.getState().playhead;
    return { lane: (hit?.dataset.lane as LaneId | undefined) ?? null, t: snapTime(live, timeAt(ev.clientX), 8 / zoom, undefined, [ph]) };
  };
  const dropKinds = (ev: React.DragEvent) => [...ev.dataTransfer.types].some((t) => t === ASSET_MIME || t === 'Files');
  const onDragOver = (ev: React.DragEvent) => {
    if (!dropKinds(ev)) return;
    ev.preventDefault();
    ev.dataTransfer.dropEffect = 'copy';
    const d = dropTarget(ev);
    setDropAt((o) => (o && o.lane === d.lane && Math.abs(o.t - d.t) < 1e-3 ? o : d));
  };
  const onDrop = async (ev: React.DragEvent) => {
    if (!dropKinds(ev)) return;
    ev.preventDefault();
    const d = dropTarget(ev);
    setDropAt(null);
    const raw = ev.dataTransfer.getData(ASSET_MIME);
    if (raw) return setNote(putOnTimeline(JSON.parse(raw), d.t, d.lane));
    const files = [...ev.dataTransfer.files];
    if (!files.length) return;
    try {
      setNote(`Importing ${files.length} file${files.length > 1 ? 's' : ''}…`);
      const got = await importFiles(files, projectId, qc);
      let t = d.t;
      let err: string | null = null;
      for (const a of got) {
        err = putOnTimeline(a, t, d.lane) ?? err;
        t += a.kind === 'image' ? 3 : (a.duration ?? 3);
      }
      setNote(err);
    } catch (x) {
      setNote((x as Error).message);
    }
  };

  // Hand tool drags the view; zoom tool zooms around the click (Alt = out).
  const tool = useEdl.getState().tool;
  const onDownCapture = (ev: React.PointerEvent) => {
    const tl = useEdl.getState().tool;
    if (tl === 'hand') {
      ev.stopPropagation();
      ev.preventDefault();
      const el = scroller.current!;
      const x0 = ev.clientX;
      const y0 = ev.clientY;
      const sl = el.scrollLeft;
      const st = el.scrollTop;
      const move = (m: PointerEvent) => {
        el.scrollLeft = sl - (m.clientX - x0);
        el.scrollTop = st - (m.clientY - y0);
      };
      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    } else if (tl === 'zoom') {
      ev.stopPropagation();
      const t = timeAt(ev.clientX);
      const nz = Math.max(8, Math.min(600, zoom * (ev.altKey ? 1 / 1.5 : 1.5)));
      setZoom(nz);
      requestAnimationFrame(() => {
        const el = scroller.current!;
        const r = el.getBoundingClientRect();
        el.scrollLeft = t * nz - (ev.clientX - r.left - HEADER_W);
      });
    }
  };

  // Rubber-band selection: drag on empty timeline space (Shift/Ctrl adds to the selection)
  const [band, setBand] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const startBand = (ev: React.PointerEvent) => {
    const el = scroller.current!;
    const r = el.getBoundingClientRect();
    const toContent = (x: number, y: number) => ({ x: x - r.left + el.scrollLeft, y: y - r.top + el.scrollTop });
    const p0 = toContent(ev.clientX, ev.clientY);
    const additive = ev.shiftKey || ev.ctrlKey || ev.metaKey;
    const before = additive ? useEdl.getState().selection : [];
    let moved = false;
    const move = (m: PointerEvent) => {
      const p1 = toContent(m.clientX, m.clientY);
      if (!moved && Math.hypot(p1.x - p0.x, p1.y - p0.y) < 5) return;
      moved = true;
      setBand({ x0: p0.x, y0: p0.y, x1: p1.x, y1: p1.y });
      // clips whose box touches the band
      const bx0 = Math.min(m.clientX, ev.clientX);
      const bx1 = Math.max(m.clientX, ev.clientX);
      const by0 = Math.min(m.clientY, ev.clientY);
      const by1 = Math.max(m.clientY, ev.clientY);
      const hit: string[] = [];
      el.querySelectorAll<HTMLElement>('[data-clip-id]').forEach((n) => {
        const b = n.getBoundingClientRect();
        if (b.right >= bx0 && b.left <= bx1 && b.bottom >= by0 && b.top <= by1) hit.push(n.dataset.clipId!);
      });
      select([...new Set([...before, ...hit])]);
    };
    const up = (u: PointerEvent) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      setBand(null);
      if (!moved) {
        // plain click on empty space: clear the selection and move the playhead
        if (!additive) select([]);
        setPlaying(false);
        setPlayhead(timeAt(u.clientX));
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  return (
    <div
      ref={scroller}
      onWheel={onWheel}
      onDragOver={onDragOver}
      onDragLeave={(ev) => {
        if (!scroller.current?.contains(ev.relatedTarget as Node)) setDropAt(null);
      }}
      onDrop={onDrop}
      data-testid="lanes"
      onPointerDownCapture={onDownCapture}
      className={cx('relative min-h-0 flex-1 overflow-auto rounded-[8px] border border-line bg-panel-2 select-none', tool === 'hand' && 'cursor-grab', tool === 'zoom' && 'cursor-zoom-in')}
    >
      <div style={{ width: width + HEADER_W }} className="relative">
        <Ruler width={width} zoom={zoom} timeAt={timeAt} />
        {live.lanes.filter((l) => showLane(layoutHold ?? live, l.id)).map((l) => (
          <LaneRow key={l.id} edl={live} lane={l.id} width={width} zoom={zoom} timeAt={timeAt} onBand={startBand} />
        ))}
        {band && (
          <div
            className="pointer-events-none absolute z-40 border border-gold bg-gold/10"
            style={{ left: Math.min(band.x0, band.x1), top: Math.min(band.y0, band.y1), width: Math.abs(band.x1 - band.x0), height: Math.abs(band.y1 - band.y0) }}
            data-testid="select-band"
          />
        )}
        {dropAt && (
          <div className="pointer-events-none absolute bottom-0 top-0 z-40 w-0.5 bg-gold" style={{ left: HEADER_W + dropAt.t * zoom }} data-testid="drop-marker">
            <span className="absolute left-1 top-0.5 whitespace-nowrap rounded-[4px] bg-gold px-1.5 py-0.5 text-[10px] font-bold text-black">
              {dropAt.lane ? LANE_INFO[dropAt.lane].name : 'Drop on a track'} · {dropAt.t.toFixed(2)} s
            </span>
          </div>
        )}
        {note && (
          <div className="sticky left-2 top-8 z-50 w-max max-w-[420px] rounded-[6px] border border-gold/50 bg-panel px-2 py-1 text-[12px] text-ink shadow-lg" data-testid="lanes-note">
            {note}
          </div>
        )}
        {/* playhead */}
        <PlayheadLine zoom={zoom} />
      </div>
    </div>
  );
}

function Ruler({ width, zoom, timeAt }: { width: number; zoom: number; timeAt(x: number): number }) {
  const markers = useEdl((s) => s.live?.markers ?? []);
  const fmtLabel = useEdl((s) => (s.live ? `${s.live.width}x${s.live.height} · 30p` : ''));
  const step = zoom > 120 ? 1 : zoom > 40 ? 5 : zoom > 15 ? 10 : 30;
  const ticks: number[] = [];
  for (let t = 0; t * zoom < width; t += step) ticks.push(t);
  const scrub = (ev: React.PointerEvent) => {
    (ev.target as HTMLElement).setPointerCapture(ev.pointerId);
    setPlaying(false);
    setPlayhead(timeAt(ev.clientX));
  };
  return (
    <div className="sticky top-0 z-20 flex h-6 bg-panel-2" style={{ height: RULER_H }}>
      <div className="sticky left-0 z-10 flex items-center border-b border-r border-line bg-panel-2 px-2 font-mono text-[10px] text-ink-3" style={{ width: HEADER_W }}>
        {fmtLabel}
      </div>
      <div
        className="relative flex-1 cursor-ew-resize border-b border-line"
        onPointerDown={scrub}
        onPointerMove={(ev) => ev.buttons === 1 && setPlayhead(timeAt(ev.clientX))}
      >
        {ticks.map((t) => (
          <div key={t} className="absolute top-0 h-full border-l border-line/80 pl-1 font-mono text-[10px] text-ink-3" style={{ left: t * zoom }}>
            {Math.floor(t / 60)}:{String(t % 60).padStart(2, '0')}
          </div>
        ))}
        {markers.map((m, i) => (
          <button
            key={`${m.t}-${i}`}
            title={`${m.label || 'Marker'} at ${m.t.toFixed(2)} s: click to remove`}
            onPointerDown={(ev) => ev.stopPropagation()}
            onClick={() => apply((e) => ({ ...e, markers: e.markers.filter((_, k) => k !== i) }), 'Remove marker')}
            className="absolute bottom-0 z-10 -ml-[5px] h-0 w-0 border-x-[5px] border-b-[9px] border-x-transparent border-b-gold hover:border-b-white"
            style={{ left: m.t * zoom }}
          />
        ))}
      </div>
    </div>
  );
}

function LaneRow({ edl, lane, width, zoom, timeAt, onBand }: { edl: Edl; lane: LaneId; width: number; zoom: number; timeAt(x: number): number; onBand(ev: React.PointerEvent): void }) {
  const info = LANE_INFO[lane];
  const l = edl.lanes.find((x) => x.id === lane)!;
  const clips = edl.clips.filter((c) => c.lane === lane);
  // Overlapping clips (counter + stickers, stacked SFX) get their own sub-rows, up to 4.
  const rows = stackRows(clips);
  const nRows = Math.min(4, (rows.size ? Math.max(...rows.values()) : 0) + 1);
  // empty overlay tracks stay slim until something is put on them
  const rowH = lane.startsWith('O') && !(layoutHold ?? edl).clips.some((c) => c.lane === lane) ? 22 : laneH(lane);
  const h = rowH + (nRows - 1) * Math.round(rowH * 0.72);
  const tool = useEdl((s) => s.tool);

  const onEmpty = (ev: React.PointerEvent) => {
    if (ev.target !== ev.currentTarget) return;
    const t = timeAt(ev.clientX);
    if (tool === 'text' && (lane === 'T2' || lane === 'G1' || lane === 'T1')) {
      const text = prompt(lane === 'G1' ? 'Graphic badge text' : lane === 'T2' ? 'Title text' : 'Caption text');
      if (!text?.trim()) return;
      const words = lane === 'T1' ? text.trim().split(/\s+/).map((w, i, a) => ({ w, start: (i * 1.5) / a.length, end: ((i + 1) * 1.5) / a.length })) : undefined;
      apply((e) => addClips(e, [{ id: newId(), lane, start: t, duration: lane === 'G1' ? 2 : 1.5, text: lane === 'T1' ? undefined : text.trim(), words }]), 'Add text');
      return;
    }
    if (tool === 'select') return onBand(ev);
    select([]);
    setPlaying(false);
    setPlayhead(t);
  };

  return (
    <div className="flex border-b border-line/70" style={{ height: h }} data-lane={lane}>
      <div className="sticky left-0 z-10 flex shrink-0 items-center gap-1 border-r border-line bg-panel px-2" style={{ width: HEADER_W }}>
        <span className="w-6 font-mono text-[11px] font-bold" style={{ color: info.color }}>
          {lane}
        </span>
        <span className="flex-1 truncate text-[12px] text-ink-2">{info.name}</span>
        {info.kind === 'audio' ? (
          <IconBtn on={!l.muted} title={l.muted ? 'Unmute lane' : 'Mute lane'} onClick={() => apply((e) => setLane(e, lane, { muted: !l.muted }), 'Mute lane')}>
            {l.muted ? <VolumeX size={13} /> : <Volume2 size={13} />}
          </IconBtn>
        ) : (
          <IconBtn on={!l.hidden} title={l.hidden ? 'Show lane' : 'Hide lane'} onClick={() => apply((e) => setLane(e, lane, { hidden: !l.hidden }), 'Hide lane')}>
            {l.hidden ? <EyeOff size={13} /> : <Eye size={13} />}
          </IconBtn>
        )}
        <IconBtn on={!l.locked} title={l.locked ? 'Unlock lane' : 'Lock lane'} onClick={() => apply((e) => setLane(e, lane, { locked: !l.locked }), 'Lock lane')}>
          {l.locked ? <Lock size={13} /> : <Unlock size={13} />}
        </IconBtn>
      </div>
      <div
        className={cx('relative', l.locked && 'bg-[repeating-linear-gradient(135deg,transparent_0_6px,rgba(255,255,255,0.03)_6px_12px)]', tool === 'text' && 'cursor-text')}
        style={{ width }}
        onPointerDown={onEmpty}
      >
        {clips.map((c) => (
          <ClipView key={c.id} c={c} edl={edl} zoom={zoom} h={nRows > 1 ? Math.round(rowH * 0.72) + 3 : rowH} top={3 + Math.min(3, rows.get(c.id) ?? 0) * Math.round(rowH * 0.72)} timeAt={timeAt} dim={l.hidden || l.muted} />
        ))}
      </div>
    </div>
  );
}

function IconBtn({ children, on, title, onClick }: { children: React.ReactNode; on: boolean; title: string; onClick(): void }) {
  return (
    <button title={title} onClick={onClick} className={cx('grid h-6 w-6 place-items-center rounded-[5px] hover:bg-raised', on ? 'text-ink-2' : 'text-gold')}>
      {children}
    </button>
  );
}

function ClipView({ c, edl, zoom, h, top, timeAt, dim }: { c: Clip; edl: Edl; zoom: number; h: number; top: number; timeAt(x: number): number; dim: boolean }) {
  const selected = useEdl((s) => s.selection.includes(c.id));
  const tool = useEdl((s) => s.tool);
  const info = LANE_INFO[c.lane];
  const left = c.start * zoom;
  const w = Math.max(3, c.duration * zoom);

  const drag = (ev: React.PointerEvent, mode: 'move' | 'left' | 'right' | 'slip') => {
    ev.stopPropagation();
    const el = ev.currentTarget as HTMLElement;
    el.setPointerCapture(ev.pointerId);
    const x0 = ev.clientX;
    const y0 = ev.clientY;
    const orig = { start: c.start, in: c.in ?? 0 };
    // the track under the pointer (clips can move to another track of the same kind)
    const laneAt = (x: number, y: number): LaneId | null => {
      const hit = document.elementsFromPoint(x, y).find((n) => (n as HTMLElement).dataset?.lane) as HTMLElement | undefined;
      const id = hit?.dataset.lane as LaneId | undefined;
      return id && LANE_INFO[id].kind === LANE_INFO[c.lane].kind ? id : null;
    };
    const tol = 8 / zoom;
    const ph = useEdl.getState().playhead;
    let moved = false;
    const compute = (e: Edl, x: number, y = y0) => {
      const dt = (x - x0) / zoom;
      if (mode === 'move') {
        const s1 = snapTime(e, orig.start + dt, tol, c.id, [ph]);
        const s2 = snapTime(e, orig.start + dt + c.duration, tol, c.id, [ph]) - c.duration;
        const ns = Math.abs(s1 - (orig.start + dt)) <= Math.abs(s2 - (orig.start + dt)) ? s1 : s2;
        const group = useEdl.getState().selection;
        if (group.length > 1 && group.includes(c.id)) return moveMany(e, group, ns - orig.start);
        let lane = Math.abs(y - y0) > 6 ? laneAt(x, y) : null;
        // only onto a track that has room there (no stacking clips on top of each other)
        if (lane && lane !== c.lane && e.clips.some((o) => o.id !== c.id && o.lane === lane && o.start < ns + c.duration - 1e-3 && clipEnd(o) > ns + 1e-3)) lane = null;
        return moveClip(e, c.id, ns, lane ?? undefined);
      }
      if (mode === 'slip') return slipClip(e, c.id, orig.in - dt * (c.speed ?? 1));
      const tt = snapTime(e, timeAt(x), tol, c.id, [ph]);
      return trimClip(e, c.id, mode, tt);
    };
    // listen on the window: the clip's element is re-created when it moves to another track
    const onMove = (m: PointerEvent) => {
      if (Math.abs(m.clientX - x0) > 2 || (mode === 'move' && Math.abs(m.clientY - y0) > 6)) moved = true;
      if (moved && mode === 'move' && !layoutHold) layoutHold = useEdl.getState().live;
      if (moved) preview((e) => compute(e, m.clientX, m.clientY));
    };
    const onUp = (u: PointerEvent) => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      layoutHold = null;
      if (!moved) return cancelPreview();
      apply((e) => compute(e, u.clientX, u.clientY), mode === 'move' ? 'Move clip' : mode === 'slip' ? 'Slip clip' : 'Trim clip');
    };
    el.releasePointerCapture?.(ev.pointerId);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const onDown = (ev: React.PointerEvent) => {
    if (ev.button !== 0) return;
    ev.stopPropagation();
    const t = timeAt(ev.clientX);
    if (tool === 'razor') return apply((e) => splitAt(e, t, c.lane), 'Razor');
    if (tool === 'ripple') return apply((e) => deleteClips(e, [c.id], true), 'Ripple delete');
    const additive = ev.shiftKey || ev.ctrlKey || ev.metaKey;
    const cur = useEdl.getState().selection;
    if (additive) {
      // toggle this clip in the selection (no drag)
      select(cur.includes(c.id) ? cur.filter((x) => x !== c.id) : [...cur, c.id]);
      return;
    }
    if (!cur.includes(c.id)) select([c.id]); // clicking a selected clip keeps the group (to drag it)
    if (tool === 'slip' && c.in != null) return drag(ev, 'slip');
    if (tool === 'select') drag(ev, 'move');
  };

  const fxLabel = c.fx?.type === 'vfx' ? `✦ ${c.name || c.fx.kind}` : c.fx?.type === 'flash' && (c.fx.track?.length || c.fx.mask) ? c.name || 'Highlight' : c.fx ? `${FX_LABEL[c.fx.type]}${c.fx.type === 'text' ? ` “${c.fx.text}”` : c.fx.type === 'sticker' && c.fx.label ? ` ${c.fx.label}` : c.fx.type === 'flash' ? ` ×${c.fx.count}${c.fx.region ? ' (region)' : ''}` : c.fx.type === 'counter' ? ` ${c.fx.steps.length} steps` : ''}` : null;
  const label = c.placeholder ? `⚠ ${c.placeholder}` : fxLabel ?? c.text ?? (c.words?.map((x) => x.w).join(' ') || c.name || (c.src ? c.src.split('/').pop() : ''));
  return (
    <div
      data-clip-id={c.id}
      onPointerDown={onDown}
      onDoubleClick={() => setPlayhead(c.start)}
      title={label}
      className={cx(
        'absolute overflow-hidden rounded-[5px] border text-[11px] leading-tight',
        selected ? 'z-10 border-white shadow-[0_0_0_1px_white]' : 'border-black/40',
        tool === 'razor' ? 'cursor-crosshair' : tool === 'select' ? 'cursor-grab' : tool === 'slip' ? 'cursor-col-resize' : 'cursor-pointer',
        dim && 'opacity-40',
        c.placeholder && 'border-dashed border-gold/80',
      )}
      style={{
        left,
        width: w,
        height: h - 6,
        top,
        background: c.placeholder ? 'repeating-linear-gradient(135deg, rgba(245,166,35,.18) 0 6px, rgba(245,166,35,.08) 6px 12px)' : info.color,
      }}
    >
      {info.kind === 'video' && c.src && w > 30 && (
        // Filmstrip: a frame every ~64 px (times rounded so frames are reused while trimming)
        <div className="pointer-events-none absolute inset-0 flex overflow-hidden opacity-80">
          {[...Array(/\.(png|jpe?g|webp|gif)$/i.test(c.src) ? 1 : Math.max(1, Math.min(16, Math.floor(w / 64)))).keys()].map((i, _, arr) => {
            const tt = Math.round(srcAt(c, c.start + (i * c.duration) / arr.length) * 2) / 2;
            return (
              <img
                key={i}
                src={`/api/media/frame?src=${encodeURIComponent(c.src!)}&t=${tt.toFixed(1)}`}
                alt=""
                draggable={false}
                loading="lazy"
                className="h-full w-[64px] shrink-0 object-cover"
              />
            );
          })}
        </div>
      )}
      {/* transition in (centred on the cut: half of it shows on this clip) */}
      {c.transIn && (
        <div
          className="pointer-events-none absolute inset-y-0 left-0 z-10 flex items-center justify-center rounded-r-[4px] border-2 border-l-0 border-black/50 bg-gold/85 shadow"
          style={{ width: Math.max(10, (c.transIn.duration / 2) * zoom) }}
          title={`Transition: ${c.transIn.type} (${c.transIn.duration.toFixed(1)} s)`}
        >
          <span className="text-[12px] font-black text-black">⇄</span>
        </div>
      )}
      {/* fades */}
      {!!c.fadeIn && <div className="pointer-events-none absolute inset-y-0 left-0 bg-gradient-to-r from-black/70 to-transparent" style={{ width: c.fadeIn * zoom }} />}
      {!!c.fadeOut && <div className="pointer-events-none absolute inset-y-0 right-0 bg-gradient-to-l from-black/70 to-transparent" style={{ width: c.fadeOut * zoom }} />}
      {/* keyframes */}
      {keyTimes(c).map((k) => (
        <span
          key={k}
          className="absolute bottom-1 z-10 h-2 w-2 -translate-x-1/2 rotate-45 border border-black/60 bg-gold"
          style={{ left: Math.max(4, Math.min(w - 4, k * zoom)) }}
          title={`Keyframe at ${k.toFixed(2)} s: click to jump`}
          onPointerDown={(ev) => {
            ev.stopPropagation();
            select([c.id]);
            setPlayhead(c.start + k);
          }}
        />
      ))}
      {info.kind === 'audio' && c.src && <Waveform src={c.src} from={c.in ?? 0} dur={srcSpan(c)} width={w} height={h - 6} />}
      <span className={cx('pointer-events-none relative block truncate px-1.5 pt-0.5 font-medium text-white drop-shadow', info.kind === 'video' && c.src && w > 30 && 'rounded-sm bg-black/35 inline-block max-w-full')}>
        {c.punchIn ? '⤢ ' : ''}
        {c.textStyle ? 'T ' : ''}
        {c.ramp?.length ? '〰 ' : c.speed && c.speed !== 1 ? `${c.speed}× ` : ''}
        {c.flow ? '✦ ' : ''}
        {label}
      </span>
      {/* trim handles */}
      {tool === 'select' && (
        <>
          <div className="absolute inset-y-0 left-0 w-1.5 cursor-ew-resize hover:bg-white/40" onPointerDown={(ev) => (select([c.id]), drag(ev, 'left'))} />
          <div className="absolute inset-y-0 right-0 w-1.5 cursor-ew-resize hover:bg-white/40" onPointerDown={(ev) => (select([c.id]), drag(ev, 'right'))} />
        </>
      )}
    </div>
  );
}

function Waveform({ src, from, dur, width, height }: { src: string; from: number; dur: number; width: number; height: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [data, setData] = useState<{ rate: number; peaks: number[] } | null>(null);
  useEffect(() => {
    let alive = true;
    getPeaks(src).then((d) => alive && setData(d));
    return () => {
      alive = false;
    };
  }, [src]);
  useEffect(() => {
    const cv = ref.current;
    if (!cv || !data) return;
    const W = Math.min(4000, Math.max(1, Math.round(width)));
    cv.width = W;
    cv.height = height;
    const g = cv.getContext('2d')!;
    g.clearRect(0, 0, W, height);
    g.fillStyle = 'rgba(0,0,0,0.45)';
    const mid = height / 2;
    for (let x = 0; x < W; x++) {
      const a = Math.floor((from + (x / W) * dur) * data.rate);
      const b = Math.max(a + 1, Math.floor((from + ((x + 1) / W) * dur) * data.rate));
      let m = 0;
      for (let i = a; i < b && i < data.peaks.length; i++) m = Math.max(m, data.peaks[i]);
      const hh = Math.max(1, m * (height - 4));
      g.fillRect(x, mid - hh / 2, 1, hh);
    }
  }, [data, from, dur, width, height]);
  return <canvas ref={ref} className="pointer-events-none absolute inset-0 h-full w-full" />;
}

export { clipEnd };

/** Greedy row assignment for overlapping clips (longest-running first keeps the top row stable). */
function stackRows(clips: Clip[]): Map<string, number> {
  const out = new Map<string, number>();
  const ends: number[] = [];
  for (const c of [...clips].sort((a, b) => a.start - b.start || b.duration - a.duration)) {
    let r = ends.findIndex((e) => e <= c.start + 1e-3);
    if (r < 0) r = ends.length;
    ends[r] = c.start + c.duration;
    out.set(c.id, r);
  }
  return out;
}
