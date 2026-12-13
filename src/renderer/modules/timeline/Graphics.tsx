/**
 * Motion graphics UI: the template gallery (toolbar → Graphics; live thumbnails drawn by the same engine) and
 * the Inspector section that edits a graphic's settings and layers.
 */
import { useEffect, useRef, useState } from 'react';
import { Shapes, Sparkles } from 'lucide-react';
import type { Job } from '@shared/types';
import { api } from '../../lib/api';
import { useJob } from '../../lib/useJob';
import { SaveAs, useInvalidatePresets, usePresets } from './Presets';
import { addClips, newId, updateClip, type Clip, type Edl } from '@shared/edl';
import { drawMg, mgBounds, MG_ANIM_LABEL, MG_ANIMS, MG_FONT_FILES, MG_LOOPS, MgSchema, mgParams, mgSettled, type Mg, type MgLayer } from '@shared/mg';
import { MG_TEMPLATES } from '@shared/mgTemplates';
import { apply, preview, select, setPlaying, useEdl } from '../../lib/edlStore';
import { cx } from '../../ui';
import { MgLinks } from './MgLinks';

const FONTS = Object.keys(MG_FONT_FILES);
const fontLoads = new Map<string, Promise<unknown>>();
/** Redraw once every font the graphic uses has loaded (each font is fetched once). */
function loadFonts(mg: Mg, redraw: () => void) {
  const fonts = [...new Set(mg.layers.map((l) => l.font).filter((f): f is string => !!f))];
  for (const f of fonts) if (!fontLoads.has(f)) fontLoads.set(f, document.fonts.load(`40px "${f}"`).catch(() => {}));
  void Promise.all(fonts.map((f) => fontLoads.get(f))).then(redraw);
}

/** A template drawn live: the settled frame, or playing on a loop while hovered. */
function MgThumb({ t, w, h, playing }: { t: { id: string; duration: number; mg: Mg }; w: number; h: number; playing: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const cv = ref.current;
    if (!cv) return;
    const g = cv.getContext('2d')!;
    const at = t.id === 'countdown' ? 1.2 : Math.min(t.duration - 0.4, mgSettled(t.mg) + 0.1);
    // drawn in a full-size frame, zoomed onto where the graphic is (small graphics would be specks otherwise)
    const FW = w >= h ? 1280 : 720;
    const FH = Math.round((FW * h) / w);
    const b = mgBounds(g, t.mg, FW, FH) ?? { x0: 0, y0: 0, x1: FW, y1: FH };
    const pad = 0.12 * FH;
    const k = Math.min(cv.width / (b.x1 - b.x0 + 2 * pad), cv.height / (b.y1 - b.y0 + 2 * pad), (3 * cv.width) / FW);
    const draw = (time: number) => {
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, cv.width, cv.height);
      g.setTransform(k, 0, 0, k, cv.width / 2 - ((b.x0 + b.x1) / 2) * k, cv.height / 2 - ((b.y0 + b.y1) / 2) * k);
      drawMg(g, t.mg, time, t.duration, FW, FH);
    };
    loadFonts(t.mg, () => draw(at));
    if (!playing) {
      draw(at);
      return;
    }
    let raf = 0;
    const t0 = performance.now();
    const tick = () => {
      draw(((performance.now() - t0) / 1000) % (t.duration + 0.4));
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [t, playing, w, h]);
  return <canvas ref={ref} width={w * 2} height={h * 2} style={{ width: w, height: h }} className="rounded-[6px] bg-[linear-gradient(135deg,#2b3a4a,#3c2f3f)]" />;
}

/** Put a template on the Graphics track at the playhead, sized for this timeline, and select it. */
export function addGraphic(t: { name: string; duration: number; mg: Mg }) {
  const s = useEdl.getState();
  if (!s.live) return;
  const id = newId();
  setPlaying(false);
  apply((e: Edl) => addClips(e, [{ id, lane: 'G1', start: s.playhead, duration: t.duration, name: t.name, mg: structuredClone(t.mg) }]), `Add ${t.name.toLowerCase()}`);
  select([id]);
}

export interface DesignedGraphic {
  mg: Mg;
  duration: number;
  name: string;
  explanation: string;
}

/** Ask Claude for a graphic (new, or a change of `base`); resolves when it's designed. */
export function useGraphicDesigner(onDone: (g: DesignedGraphic) => void) {
  const [started, setStarted] = useState<Job | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const job = useJob(started, [['usage'], ['presets']]);
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    if (job?.status === 'done') {
      done.current(job.result as DesignedGraphic);
      setStarted(null);
    }
    if (job?.status === 'error') {
      setErr(job.error ?? 'Couldn’t design that graphic');
      setStarted(null);
    }
  }, [job?.status]); // eslint-disable-line react-hooks/exhaustive-deps
  const run = async (description: string, base?: { mg: Mg; duration: number }, save = !base) => {
    const live = useEdl.getState().live;
    setErr(null);
    try {
      setStarted((await api.aiGraphic({ description, base: base ?? null, w: live?.width ?? 1920, h: live?.height ?? 1080, save })).job);
    } catch (x) {
      setErr((x as Error).message);
    }
  };
  return { run, busy: job?.status === 'running', step: job?.step, err };
}

const IDEAS = ['a neon “GAME OVER” that glitches in', 'a kill feed line: “you eliminated Bot_42”', 'a big gold “VICTORY” with confetti shapes', 'a sleek end card: “thanks for watching” + subscribe'];

export function GraphicsMenu() {
  const [open, setOpen] = useState(false);
  const [hover, setHover] = useState<string | null>(null);
  const [desc, setDesc] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const live = useEdl((s) => s.live);
  const mine = usePresets('graphic');
  const invalidate = useInvalidatePresets();
  const ai = useGraphicDesigner((g) => {
    addGraphic({ name: g.name, duration: g.duration, mg: g.mg });
    setDesc('');
    setOpen(false);
  });
  // closes on a click outside (not while Claude is working)
  useEffect(() => {
    if (!open) return;
    const off = (e: MouseEvent) => !ai.busy && box.current && !box.current.contains(e.target as Node) && setOpen(false);
    window.addEventListener('mousedown', off);
    return () => window.removeEventListener('mousedown', off);
  }, [open, ai.busy]);
  const asp = live ? live.width / live.height : 16 / 9;
  // thumbnails in the timeline's shape
  const tw = asp >= 1 ? 132 : 64;
  const th = Math.round(tw / asp);
  const tile = (t: { id: string; name: string; hint: string; duration: number; mg: Mg }, onDelete?: () => void) => (
    <div key={t.id} className="group relative">
      <button
        onMouseEnter={() => setHover(t.id)}
        onMouseLeave={() => setHover(null)}
        onClick={() => {
          addGraphic(t);
          setOpen(false);
        }}
        className="w-full rounded-[7px] p-1 text-left hover:bg-raised"
        data-testid={`mg-${t.id}`}
      >
        <div className="grid place-items-center" style={{ height: Math.max(th, 74) }}>
          <MgThumb t={t} w={tw} h={th} playing={hover === t.id} />
        </div>
        <div className="mt-1 truncate text-[12px] font-semibold text-ink">{t.name}</div>
        <div className="truncate text-[10px] leading-tight text-ink-3">{t.hint}</div>
      </button>
      {onDelete && (
        <button onClick={onDelete} className="absolute right-1 top-1 hidden h-5 w-5 place-items-center rounded-full bg-black/70 text-[11px] text-ink-2 hover:text-rec group-hover:grid" title="Delete from My graphics">
          ×
        </button>
      )}
    </div>
  );
  return (
    <div className="relative" ref={box}>
      <button title="Motion graphics: lower thirds, counters, callouts, titles…" onClick={() => setOpen(!open)} className="flex h-8 items-center gap-1 rounded-[7px] px-2 text-[12px] font-semibold text-ink-2 hover:bg-raised" aria-label="Add motion graphic" data-testid="graphics-menu">
        <Shapes size={15} /> Graphics
      </button>
      {open && (
        <div className="absolute bottom-9 left-0 z-40 max-h-[520px] w-[600px] overflow-y-auto rounded-[8px] border border-line bg-panel-2 p-2 shadow-2xl">
          <form
            className="mb-2 space-y-1 rounded-[7px] border border-gold/40 bg-gold/5 p-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (desc.trim().length >= 3 && !ai.busy) ai.run(desc.trim());
            }}
          >
            <div className="flex items-center gap-1.5">
              <Sparkles size={14} className="shrink-0 text-gold" />
              <input
                value={desc}
                onChange={(e) => setDesc(e.target.value)}
                onKeyDown={(e) => e.stopPropagation()}
                disabled={ai.busy}
                placeholder="Describe a graphic, e.g. a neon “GAME OVER” that glitches in"
                className="field h-8 min-w-0 flex-1 px-2 text-[12px]"
                aria-label="Describe a graphic"
                data-testid="mg-ai-input"
              />
              <button disabled={ai.busy || desc.trim().length < 3} className="btn-gold h-8 shrink-0 rounded-[7px] px-3 text-[12px] font-semibold disabled:opacity-50" data-testid="mg-ai-create">
                {ai.busy ? `${ai.step ?? 'Designing'}…` : 'Create'}
              </button>
            </div>
            {ai.err && <p className="text-[11px] text-rec">{ai.err}</p>}
            {!ai.busy && !desc && (
              <div className="flex flex-wrap gap-1">
                {IDEAS.map((x) => (
                  <button type="button" key={x} onClick={() => setDesc(x)} className="rounded-[5px] bg-panel px-1.5 py-0.5 text-[10px] text-ink-3 hover:text-gold">
                    {x}
                  </button>
                ))}
              </div>
            )}
            <div className="text-[10px] text-ink-3">Claude designs it, puts it at the playhead and saves it in My graphics.</div>
          </form>
          {mine.length > 0 && (
            <>
              <div className="mb-1 text-[11px] font-bold uppercase tracking-wide text-ink-3">My graphics</div>
              <div className="mb-2 grid grid-cols-4 gap-2" data-testid="my-graphics">
                {mine.map((p) =>
                  tile({ id: p.id, name: p.name, hint: p.source === 'ai' ? 'made with AI' : 'saved', duration: p.data.duration, mg: { ...p.data.mg, name: p.name } }, async () => {
                    if (!confirm(`Delete “${p.name}” from My graphics? Graphics already on timelines stay.`)) return;
                    await api.deletePreset(p.id);
                    invalidate('graphic');
                  }),
                )}
              </div>
            </>
          )}
          <div className="mb-1 text-[11px] font-bold uppercase tracking-wide text-ink-3">Templates · click to add at the playhead, hover to play</div>
          <div className="grid grid-cols-4 gap-2">{MG_TEMPLATES.map((t) => tile(t))}</div>
        </div>
      )}
    </div>
  );
}

// ── Inspector ────────────────────────────────────────────────────────────────
/** An AI change keeps the graphic's links (beat, follow, counter steps of layers it kept). */
function keepLinks(old: Mg | undefined, next: Mg): Mg {
  if (!old) return next;
  const at = new Map(old.layers.filter((l) => l.count?.at).map((l) => [l.id, l.count!]));
  return {
    ...next,
    link: next.link ?? old.link,
    layers: next.layers.map((l) => (l.count && at.has(l.id) && !l.count.at ? { ...l, count: { ...l.count, at: at.get(l.id)!.at, by: l.count.by ?? at.get(l.id)!.by, source: at.get(l.id)!.source } } : l)),
  };
}
export const editMg = (id: string, fn: (mg: Mg) => Mg) => (e: Edl) => {
  const c = e.clips.find((x) => x.id === id);
  if (!c?.mg) return e;
  const next = MgSchema.safeParse(fn(c.mg));
  return next.success ? updateClip(e, id, { ...c, mg: next.data }) : e;
};
const setLayer = (id: string, li: number, patch: Partial<MgLayer>) => editMg(id, (mg) => ({ ...mg, layers: mg.layers.map((l, i) => (i === li ? { ...l, ...patch } : l)) }));

/** Colour field that keeps an alpha suffix (#rrggbbaa) and shows {{settings}} as such. */
function ColorField({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  const hex = /^#[0-9a-f]{6}/i.test(value) ? value.slice(0, 7) : '#ffffff';
  return <input type="color" value={hex} onChange={(e) => onChange(e.target.value + (value.length === 9 && value.startsWith('#') ? value.slice(7) : ''))} className="h-6 w-8 cursor-pointer rounded border border-line bg-transparent" aria-label={label} />;
}

/** Slider that previews while dragging and makes one undo step on release. */
function Num({ label, value, min, max, step, onLive, onCommit, fmt }: { label: string; value: number; min: number; max: number; step: number; onLive: (v: number) => void; onCommit: (v: number) => void; fmt?: (v: number) => string }) {
  const cur = useRef<number | null>(null);
  return (
    <label className="grid grid-cols-[64px_1fr_38px] items-center gap-1.5 text-[11px] text-ink-2">
      <span className="truncate">{label}</span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={Math.max(min, Math.min(max, value))}
        onChange={(e) => {
          cur.current = Number(e.target.value);
          onLive(cur.current);
        }}
        onPointerUp={() => cur.current != null && (onCommit(cur.current), (cur.current = null))}
        onKeyUp={() => cur.current != null && (onCommit(cur.current), (cur.current = null))}
        className="w-full accent-[var(--color-gold,#d4a72c)]"
        aria-label={label}
      />
      <span className="text-right tabular-nums text-ink-3">{fmt ? fmt(value) : value.toFixed(2)}</span>
    </label>
  );
}

const pct = (v: number) => `${Math.round(v * 100)}%`;
const sec = (v: number) => `${v.toFixed(2)}s`;

function LayerEditor({ c, li }: { c: Clip; li: number }) {
  const l = c.mg!.layers[li];
  const live = (patch: Partial<MgLayer>) => preview(setLayer(c.id, li, patch));
  const commit = (patch: Partial<MgLayer>, what = 'Graphic layer') => apply(setLayer(c.id, li, patch), what);
  const N = (label: string, k: 'x' | 'y' | 'scale' | 'rotation' | 'opacity' | 'size' | 'w' | 'h' | 'start' | 'end', min: number, max: number, step: number, fmt?: (v: number) => string) => (
    <Num label={label} value={(l[k] as number | undefined) ?? (k === 'size' ? 0.08 : 0)} min={min} max={max} step={step} fmt={fmt} onLive={(v) => live({ [k]: v })} onCommit={(v) => commit({ [k]: v })} />
  );
  const anim = (k: 'in' | 'out') => {
    const a = l[k];
    return (
      <div className="space-y-1 rounded-[6px] bg-black/20 p-1.5">
        <div className="flex items-center gap-1.5 text-[11px] text-ink-2">
          <span className="w-14">{k === 'in' ? 'Comes in' : 'Goes out'}</span>
          <select
            value={a?.type ?? 'none'}
            onChange={(e) => commit({ [k]: e.target.value === 'none' ? undefined : { dur: 0.45, delay: 0, by: 'whole', stagger: 0.04, ...a, type: e.target.value } } as Partial<MgLayer>, 'Graphic animation')}
            className="field h-6 flex-1 px-1 text-[11px]"
            aria-label={`${k} animation`}
          >
            {MG_ANIMS.map((x) => (
              <option key={x} value={x}>
                {MG_ANIM_LABEL[x]}
              </option>
            ))}
          </select>
          {l.type === 'text' && a && (
            <select value={a.by} onChange={(e) => commit({ [k]: { ...a, by: e.target.value } } as Partial<MgLayer>, 'Graphic animation')} className="field h-6 w-[74px] px-1 text-[11px]" aria-label="Animate by">
              <option value="whole">Whole</option>
              <option value="word">By word</option>
              <option value="letter">By letter</option>
            </select>
          )}
        </div>
        {a && (
          <>
            <Num label="Length" value={a.dur} min={0.05} max={2} step={0.05} fmt={sec} onLive={(v) => live({ [k]: { ...a, dur: v } })} onCommit={(v) => commit({ [k]: { ...a, dur: v } })} />
            {k === 'in' && <Num label="Delay" value={a.delay} min={0} max={3} step={0.05} fmt={sec} onLive={(v) => live({ in: { ...a, delay: v } })} onCommit={(v) => commit({ in: { ...a, delay: v } })} />}
            {a.by !== 'whole' && <Num label="Stagger" value={a.stagger} min={0} max={0.3} step={0.01} fmt={sec} onLive={(v) => live({ [k]: { ...a, stagger: v } })} onCommit={(v) => commit({ [k]: { ...a, stagger: v } })} />}
          </>
        )}
      </div>
    );
  };
  return (
    <div className="space-y-1.5 border-t border-line pt-1.5">
      {l.type === 'text' && (
        <>
          <textarea
            key={`${c.id}-${li}-${l.text}`}
            defaultValue={l.text}
            rows={Math.min(3, (l.text ?? '').split('\n').length)}
            onKeyDown={(e) => e.stopPropagation()}
            onBlur={(e) => e.target.value !== l.text && commit({ text: e.target.value }, 'Graphic text')}
            className="field w-full resize-none px-1.5 py-1 text-[12px]"
            aria-label="Layer text"
          />
          {/\{\{\w+\}\}/.test(l.text ?? '') && <p className="text-[10px] text-ink-3">{'{{…}}'} comes from the settings above. {l.count ? '{n} is the counter.' : ''}</p>}
          <div className="flex items-center gap-1.5">
            <select value={l.font ?? 'Inter ExtraBold'} onChange={(e) => commit({ font: e.target.value }, 'Graphic font')} className="field h-6 flex-1 px-1 text-[11px]" style={{ fontFamily: `"${l.font ?? 'Inter ExtraBold'}"` }} aria-label="Font">
              {FONTS.map((f) => (
                <option key={f} value={f} style={{ fontFamily: `"${f}"` }}>
                  {f}
                </option>
              ))}
            </select>
            <label className="flex items-center gap-1 text-[11px] text-ink-3">
              <input type="checkbox" checked={!!l.upper} onChange={(e) => commit({ upper: e.target.checked }, 'Graphic text')} />
              CAPS
            </label>
          </div>
          {N('Size', 'size', 0.01, 0.3, 0.002, pct)}
        </>
      )}
      {l.type !== 'text' && !l.wrap && (
        <>
          {N('Width', 'w', 0.002, 1.5, 0.002, pct)}
          {N('Height', 'h', 0.002, 1.5, 0.002, pct)}
        </>
      )}
      <div className="flex items-center gap-1.5 text-[11px] text-ink-2">
        <span className="w-14">Colour</span>
        {l.fill?.startsWith('{{') ? (
          <span className="flex-1 text-ink-3">from setting {l.fill}</span>
        ) : (
          <ColorField value={l.fill ?? '#ffffff'} onChange={(v) => commit({ fill: v }, 'Graphic colour')} label="Fill colour" />
        )}
        {l.fill?.startsWith('{{') && (
          <button onClick={() => commit({ fill: '#ffffff' }, 'Graphic colour')} className="text-[10px] text-ink-3 hover:text-gold">
            own colour
          </button>
        )}
      </div>
      {!l.row && !l.wrap && !l.pin && N('X', 'x', -0.2, 1.2, 0.002, pct)}
      {N('Y', 'y', -0.2, 1.2, 0.002, pct)}
      {N('Scale', 'scale', 0, 3, 0.01, pct)}
      {N('Rotation', 'rotation', -180, 180, 1, (v) => `${Math.round(v)}°`)}
      {N('Opacity', 'opacity', 0, 1, 0.01, pct)}
      {anim('in')}
      {anim('out')}
      <div className="space-y-1 rounded-[6px] bg-black/20 p-1.5">
        <div className="flex items-center gap-1.5 text-[11px] text-ink-2">
          <span className="w-14">While on</span>
          <select value={l.loop?.type ?? 'none'} onChange={(e) => commit({ loop: e.target.value === 'none' ? undefined : { speed: 1, amount: 0.05, ...l.loop, type: e.target.value as never } }, 'Graphic loop')} className="field h-6 flex-1 px-1 text-[11px]" aria-label="Loop">
            {MG_LOOPS.map((x) => (
              <option key={x} value={x}>
                {x === 'none' ? 'Still' : x[0].toUpperCase() + x.slice(1)}
              </option>
            ))}
          </select>
        </div>
        {l.loop && l.loop.type !== 'none' && (
          <>
            <Num label="Speed" value={l.loop.speed} min={0.1} max={6} step={0.1} onLive={(v) => live({ loop: { ...l.loop!, speed: v } })} onCommit={(v) => commit({ loop: { ...l.loop!, speed: v } })} />
            {!['spin', 'blink'].includes(l.loop.type) && <Num label="Amount" value={l.loop.amount} min={0} max={0.3} step={0.002} onLive={(v) => live({ loop: { ...l.loop!, amount: v } })} onCommit={(v) => commit({ loop: { ...l.loop!, amount: v } })} />}
          </>
        )}
      </div>
      {N('Starts at', 'start', 0, Math.max(0.1, c.duration - 0.1), 0.05, sec)}
      {l.dur == null && N('Leaves early', 'end', 0, Math.max(0.1, c.duration - 0.1), 0.05, sec)}
    </div>
  );
}

const LAYER_ICON: Record<MgLayer['type'], string> = { text: 'T', rect: '▭', ellipse: '◯', poly: '◆', image: '🖼' };

export function MgSection({ c }: { c: Clip }) {
  const mg = c.mg!;
  const [open, setOpen] = useState<number | null>(null);
  const [change, setChange] = useState('');
  const invalidate = useInvalidatePresets();
  const ai = useGraphicDesigner((g) => {
    // one undo step; the clip keeps its place, and takes the new length if Claude changed it
    apply((e) => {
      const cur = e.clips.find((x) => x.id === c.id);
      if (!cur) return e;
      return updateClip(e, c.id, { mg: keepLinks(cur.mg, { ...g.mg, name: cur.mg?.name ?? g.name }), ...(Math.abs(g.duration - cur.duration) > 0.05 && g.duration !== c.duration ? { duration: g.duration } : {}) });
    }, 'Change graphic with AI');
    setChange('');
  });
  const params = mgParams(mg);
  const setParam = (k: string, v: string, live = false) => (live ? preview : (f: (e: Edl) => Edl) => apply(f, 'Graphic setting'))(editMg(c.id, (m) => ({ ...m, params: { ...m.params, [k]: v } })));
  const addLayer = (type: 'text' | 'rect' | 'ellipse') => {
    const id = `l${Date.now().toString(36)}`;
    apply(editMg(c.id, (m) => ({ ...m, layers: [...m.layers, MgSchema.parse({ layers: [type === 'text' ? { id, type, x: 0.5, y: 0.5, text: 'New text', font: 'Inter ExtraBold', size: 0.07, fill: '#ffffff', in: { type: 'pop' }, out: { type: 'fade', dur: 0.2 } } : { id, type, x: 0.5, y: 0.5, w: 0.2, h: 0.1, fill: '#ffb800', radius: type === 'rect' ? 0.01 : undefined, in: { type: 'pop' }, out: { type: 'fade', dur: 0.2 } }] }).layers[0]] })), 'Add graphic layer');
    setOpen(mg.layers.length);
  };
  const move = (i: number, d: -1 | 1) =>
    apply(
      editMg(c.id, (m) => {
        const ls = [...m.layers];
        const j = i + d;
        if (j < 0 || j >= ls.length) return m;
        [ls[i], ls[j]] = [ls[j], ls[i]];
        return { ...m, layers: ls };
      }),
      'Reorder graphic layers',
    );
  return (
    <div className="space-y-1.5 rounded-[8px] border border-line bg-panel p-2" data-testid="mg-section">
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-bold uppercase tracking-wide text-ink-3">Motion graphic{mg.name ? ` · ${mg.name}` : ''}</span>
        <SaveAs
          label="Save"
          placeholder="Graphic name"
          initial={mg.name ?? c.name ?? 'My graphic'}
          testId="mg-save"
          onSave={async (name) => {
            // links are timeline times of this video: a saved graphic goes elsewhere, so it's saved without them
            await api.savePreset({ kind: 'graphic', name, data: { mg: { ...mg, name, link: undefined, layers: mg.layers.map((l) => (l.count?.at ? { ...l, count: { ...l.count, at: undefined, source: undefined } } : l)) }, duration: c.duration } });
            invalidate('graphic');
          }}
        />
      </div>
      <form
        className="flex items-center gap-1"
        onSubmit={(e) => {
          e.preventDefault();
          if (change.trim().length >= 3 && !ai.busy) ai.run(change.trim(), { mg, duration: c.duration });
        }}
      >
        <Sparkles size={13} className="shrink-0 text-gold" />
        <input
          value={change}
          onChange={(e) => setChange(e.target.value)}
          onKeyDown={(e) => e.stopPropagation()}
          disabled={ai.busy}
          placeholder={ai.busy ? `${ai.step ?? 'Changing'}…` : 'Change with AI: “red, slide in from the right”'}
          className="field h-7 min-w-0 flex-1 px-1.5 text-[11px]"
          aria-label="Change the graphic with AI"
          data-testid="mg-ai-change"
        />
        <button disabled={ai.busy || change.trim().length < 3} className="btn-dark h-7 shrink-0 rounded-[6px] px-2 text-[11px] font-semibold disabled:opacity-40" data-testid="mg-ai-change-go">
          {ai.busy ? '…' : 'Change'}
        </button>
      </form>
      {ai.err && <p className="text-[11px] text-rec">{ai.err}</p>}
      {params.length > 0 && (
        <div className="space-y-1">
          {params.map((p) => (
            <label key={p.key} className="flex items-center gap-1.5 text-[11px] text-ink-2">
              <span className="w-16 truncate capitalize">{p.key}</span>
              {p.color ? (
                <ColorField value={p.value} onChange={(v) => setParam(p.key, v)} label={p.key} />
              ) : (
                <input key={`${c.id}-${p.key}-${p.value}`} defaultValue={p.value} onKeyDown={(e) => (e.stopPropagation(), e.key === 'Enter' && (e.target as HTMLInputElement).blur())} onBlur={(e) => e.target.value !== p.value && setParam(p.key, e.target.value)} className="field h-6 flex-1 px-1.5 text-[12px]" aria-label={p.key} data-testid={`mg-param-${p.key}`} />
              )}
            </label>
          ))}
        </div>
      )}
      <div className="text-[10px] font-semibold uppercase tracking-wide text-ink-3">Layers (top = in front)</div>
      <div className="space-y-0.5">
        {mg.layers
          .map((l, i) => ({ l, i }))
          .reverse()
          .map(({ l, i }) => (
            <div key={l.id} className={cx('rounded-[6px]', open === i && 'bg-black/20 p-1')}>
              <div className="flex items-center gap-1.5 text-[11px]">
                <button onClick={() => setOpen(open === i ? null : i)} className={cx('flex flex-1 items-center gap-1.5 truncate rounded px-1 py-0.5 text-left hover:bg-raised', open === i ? 'text-gold' : 'text-ink-2')} data-testid={`mg-layer-${l.id}`}>
                  <span className="w-4 text-center text-ink-3">{LAYER_ICON[l.type]}</span>
                  <span className="truncate">{l.name ?? (l.type === 'text' ? l.text : l.id)}</span>
                </button>
                <button onClick={() => move(i, 1)} className="text-ink-3 hover:text-ink" title="Bring forward">
                  ↑
                </button>
                <button onClick={() => move(i, -1)} className="text-ink-3 hover:text-ink" title="Send back">
                  ↓
                </button>
                <button onClick={() => apply(editMg(c.id, (m) => ({ ...m, layers: m.layers.filter((_, j) => j !== i) })), 'Delete graphic layer')} className="text-ink-3 hover:text-rec" title="Delete layer">
                  ✕
                </button>
              </div>
              {open === i && <LayerEditor c={c} li={i} />}
            </div>
          ))}
      </div>
      <div className="flex gap-1">
        {(
          [
            ['text', '+ Text'],
            ['rect', '+ Box'],
            ['ellipse', '+ Circle'],
          ] as const
        ).map(([k, label]) => (
          <button key={k} onClick={() => addLayer(k)} className="h-6 flex-1 rounded-[6px] bg-raised text-[11px] text-ink-2 hover:text-ink">
            {label}
          </button>
        ))}
      </div>
      <MgLinks c={c} />
      <p className="text-[10px] leading-snug text-ink-3">Trim the clip to change how long it stays. Transform below moves or scales the whole graphic.</p>
    </div>
  );
}
