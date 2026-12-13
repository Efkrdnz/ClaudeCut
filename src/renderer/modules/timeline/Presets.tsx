/**
 * Presets: transitions (ready-made styles, your own, and ones the AI designs), colour looks, text styles and
 * AI recipes. Saved in the app; transitions are also copied into the clips that use them.
 */
import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Bookmark, Check, Pencil, Sparkles, Trash2, Wand2, X } from 'lucide-react';
import type { Preset, PresetKind } from '@shared/presets';
import { addGraphic } from './Graphics';
import type { TransDef } from '@shared/fx';
import { curveAt, easeP, RGB_MAX, transLook, TRANS_STYLES, TRANS_BLUR } from '@shared/transitions';
import { applyGlitch } from '../../lib/glFx';
import { gradeOf, withGrade, type Grade } from '@shared/grade';
import { TEXT_DEFAULT, textStyleOf } from '@shared/anim';
import { updateClip, type Clip, type Edl } from '@shared/edl';
import type { Job } from '@shared/types';
import { api } from '../../lib/api';
import { apply, useEdl } from '../../lib/edlStore';
import { useJob } from '../../lib/useJob';
import { cx } from '../../ui';

export function usePresets<K extends PresetKind>(kind: K) {
  return useQuery({ queryKey: ['presets', kind], queryFn: () => api.presets(kind) as Promise<Preset<K>[]> }).data ?? [];
}
export function useInvalidatePresets() {
  const qc = useQueryClient();
  return (kind?: PresetKind) => qc.invalidateQueries({ queryKey: kind ? ['presets', kind] : ['presets'] });
}

// ── Transition thumbnails ────────────────────────────────────────────────────
function card(g: CanvasRenderingContext2D, W: number, H: number, which: 'A' | 'B') {
  const grd = g.createLinearGradient(0, 0, W, H);
  if (which === 'A') {
    grd.addColorStop(0, '#2f5fa8');
    grd.addColorStop(1, '#12243f');
  } else {
    grd.addColorStop(0, '#f0c040');
    grd.addColorStop(1, '#b0611a');
  }
  g.fillStyle = grd;
  g.fillRect(0, 0, W, H);
  g.fillStyle = 'rgba(255,255,255,0.85)';
  g.font = `bold ${Math.round(H * 0.5)}px Inter, sans-serif`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(which, W / 2, H / 2 + 1);
}

let thumbIn: HTMLCanvasElement | null = null;
let thumbOut: HTMLCanvasElement | null = null;

/** Draws clip A → clip B through a transition at progress p (same looks as the preview). */
function drawTrans(g: CanvasRenderingContext2D, W: number, H: number, type: string, def: TransDef | null, p: number) {
  g.save();
  g.fillStyle = '#000';
  g.fillRect(0, 0, W, H);
  const dip = type === 'dip-black' || type === 'dip-white';
  const hard = dip || (type === 'custom' && def?.overlap === false);
  const layer = (which: 'A' | 'B', side: 'in' | 'out') => {
    const lk = transLook(type, p, side, def);
    g.save();
    g.globalAlpha = lk.alpha;
    if (lk.blur > 0.002) g.filter = `blur(${(lk.blur * TRANS_BLUR * W).toFixed(2)}px)`;
    g.translate(W / 2 + lk.dx * W, H / 2 + lk.dy * H);
    if (lk.rotation) g.rotate((lk.rotation * Math.PI) / 180);
    g.scale(lk.scale, lk.scale);
    g.translate(-W / 2, -H / 2);
    if (lk.wipe) {
      const f = lk.wipe.frac;
      g.beginPath();
      if (lk.wipe.dir === 'left') g.rect(W * (1 - f), 0, W * f, H);
      else if (lk.wipe.dir === 'right') g.rect(0, 0, W * f, H);
      else if (lk.wipe.dir === 'up') g.rect(0, H * (1 - f), W, H * f);
      else g.rect(0, 0, W, H * f);
      g.clip();
    }
    if (lk.iris != null) {
      g.beginPath();
      g.arc(W / 2, H / 2, Math.max(0, lk.iris) * Math.hypot(W / 2, H / 2), 0, Math.PI * 2);
      g.clip();
    }
    if (lk.rgb > 0.002 || lk.glitch > 0.002) {
      // glitch / RGB split through the same shader as the preview
      thumbIn ??= document.createElement('canvas');
      if (thumbIn.width !== W || thumbIn.height !== H) Object.assign(thumbIn, { width: W, height: H });
      const tg = thumbIn.getContext('2d')!;
      tg.clearRect(0, 0, W, H);
      card(tg, W, H, which);
      thumbOut ??= document.createElement('canvas');
      g.drawImage(applyGlitch(thumbIn, lk.rgb * RGB_MAX, lk.glitch, lk.tick, thumbOut) ?? thumbIn, 0, 0);
    } else card(g, W, H, which);
    g.restore();
  };
  if (hard) {
    if (p < 0.5) layer('A', 'out');
    else layer('B', 'in');
  } else {
    layer('A', 'out');
    layer('B', 'in');
  }
  const flash = dip ? { color: type === 'dip-white' ? '#ffffff' : '#000000', a: 1 - Math.abs(2 * p - 1) } : def?.flash ? { color: def.flash.color, a: curveAt(def.flash.keys, easeP(p, def.ease)) } : null;
  if (flash && flash.a > 0.001) {
    g.globalAlpha = Math.min(1, flash.a);
    g.fillStyle = flash.color;
    g.fillRect(0, 0, W, H);
  }
  g.restore();
}

/** A little looping A → B animation of a transition (plays while hovered, or always when `play`). */
export function TransThumb({ type, def, play = false, w = 64, h = 36 }: { type: string; def?: TransDef | null; play?: boolean; w?: number; h?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [hover, setHover] = useState(false);
  const on = play || hover;
  useEffect(() => {
    const cv = ref.current;
    if (!cv) return;
    const g = cv.getContext('2d')!;
    const W = w * 2;
    const H = h * 2;
    if (cv.width !== W) Object.assign(cv, { width: W, height: H });
    if (!on) {
      drawTrans(g, W, H, type, def ?? null, 0.5);
      return;
    }
    let raf = 0;
    const t0 = performance.now();
    const tick = (now: number) => {
      const cyc = ((now - t0) / 1000) % 1.8; // hold A, transition 1 s, hold B
      const p = Math.max(0, Math.min(1, (cyc - 0.35) / 1));
      drawTrans(g, W, H, type, def ?? null, p);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [on, type, def, w, h]);
  return <canvas ref={ref} onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)} style={{ width: w, height: h }} className="block rounded-[4px]" />;
}

// ── Save-as (inline, Electron has no prompt()) ───────────────────────────────
export function SaveAs({ label = 'Save', placeholder = 'Name', initial = '', onSave, testId }: { label?: string; placeholder?: string; initial?: string; onSave(name: string): Promise<unknown> | void; testId?: string }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(initial);
  const [busy, setBusy] = useState(false);
  if (!open)
    return (
      <button onClick={() => (setName(initial), setOpen(true))} className="flex items-center gap-1 text-[11px] text-ink-3 hover:text-gold" data-testid={testId}>
        <Bookmark size={11} /> {label}
      </button>
    );
  const go = async () => {
    if (!name.trim()) return;
    setBusy(true);
    try {
      await onSave(name.trim());
      setOpen(false);
    } finally {
      setBusy(false);
    }
  };
  return (
    <span className="flex items-center gap-1">
      <input
        autoFocus
        value={name}
        placeholder={placeholder}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter') go();
          if (e.key === 'Escape') setOpen(false);
        }}
        className="field h-6 w-32 px-1.5 text-[11px]"
        aria-label="Preset name"
      />
      <button disabled={busy} onClick={go} className="text-payoff hover:text-ink" title="Save">
        <Check size={13} />
      </button>
      <button onClick={() => setOpen(false)} className="text-ink-3 hover:text-ink" title="Cancel">
        <X size={13} />
      </button>
    </span>
  );
}

const edit = (id: string, fn: (c: Clip) => Clip) => (e: Edl) => {
  const cur = e.clips.find((x) => x.id === id);
  return cur ? updateClip(e, id, fn(cur)) : e;
};

// ── Transitions ──────────────────────────────────────────────────────────────
type TransIn = NonNullable<Clip['transIn']>;

/** Ready-made styles, your saved transitions, and "create with AI" for the transition into clip c. */
export function TransitionLibrary({ c, dur, set }: { c: Clip; dur: number; set(t: TransIn | undefined, label: string): void }) {
  const mine = usePresets('transition');
  const invalidate = useInvalidatePresets();
  const cur = c.transIn;
  const curDef = cur?.type === 'custom' ? cur.def ?? null : null;
  const [desc, setDesc] = useState('');
  const [started, setStarted] = useState<Job | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const job = useJob(started, [['presets', 'transition']]);
  const running = job?.status === 'running';
  const changing = useRef(false);

  useEffect(() => {
    if (job?.status === 'done' && started) {
      const r = job.result as { def: TransDef; duration: number; explanation: string; preset: Preset<'transition'> | null };
      set({ type: 'custom', duration: r.duration, def: r.def, preset: r.preset?.id }, `AI transition: ${r.def.name}`);
      setNote(`${r.def.name}: ${r.explanation}${r.preset ? ' Saved in My transitions.' : ''}`);
      setDesc('');
      setStarted(null);
      invalidate('transition');
    }
    if (job?.status === 'error') {
      setErr(job.error ?? 'Couldn’t design that transition');
      setStarted(null);
    }
  }, [job?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  const create = async (change: boolean) => {
    if (!desc.trim()) return;
    setErr(null);
    setNote(null);
    changing.current = change;
    try {
      setStarted((await api.aiTransition({ description: desc.trim(), base: change && curDef ? { def: curDef, duration: cur!.duration } : null, save: true })).job);
    } catch (x) {
      setErr((x as Error).message);
    }
  };
  const tile = (key: string, label: string, def: TransDef, active: boolean, onClick: () => void, extra?: React.ReactNode) => (
    <div key={key} className={cx('group relative overflow-hidden rounded-[6px] border', active ? 'border-gold' : 'border-line hover:border-ink-3')}>
      <button onClick={onClick} className="block w-full" title={`${label} (hover to play)`} data-testid={`trans-${key}`}>
        <TransThumb type="custom" def={def} w={72} h={40} play={active} />
        <span className={cx('block truncate px-1 py-0.5 text-left text-[10px]', active ? 'font-semibold text-gold' : 'text-ink-2')}>{label}</span>
      </button>
      {extra}
    </div>
  );
  return (
    <div className="space-y-1.5" data-testid="transition-library">
      <div className="text-[10px] font-bold uppercase tracking-wide text-ink-3">Styles</div>
      <div className="grid grid-cols-3 gap-1">
        {TRANS_STYLES.map((s) => tile(s.id, s.def.name, s.def, !!curDef && !cur?.preset && curDef.name === s.def.name, () => set({ type: 'custom', duration: cur?.duration ?? dur, def: s.def }, `Transition: ${s.def.name}`)))}
      </div>
      <div className="flex items-center justify-between">
        <span className="text-[10px] font-bold uppercase tracking-wide text-ink-3">My transitions{mine.length ? ` · ${mine.length}` : ''}</span>
        {curDef && !mine.some((p) => p.id === cur?.preset) && (
          <SaveAs
            label="Save this one"
            initial={curDef.name}
            testId="save-transition"
            onSave={async (name) => {
              const p = await api.savePreset({ kind: 'transition', name, data: { def: { ...curDef, name: name.slice(0, 40) }, duration: cur!.duration } });
              set({ ...cur!, preset: p.id }, 'Save transition');
              invalidate('transition');
            }}
          />
        )}
      </div>
      {mine.length ? (
        <div className="grid grid-cols-3 gap-1">
          {mine.map((p) =>
            tile(
              p.id,
              p.name,
              p.data.def,
              cur?.preset === p.id,
              () => set({ type: 'custom', duration: p.data.duration, def: p.data.def, preset: p.id }, `Transition: ${p.name}`),
              <button
                onClick={async () => {
                  await api.deletePreset(p.id);
                  invalidate('transition');
                }}
                className="absolute right-0.5 top-0.5 hidden rounded bg-black/70 p-0.5 text-ink-3 hover:text-rec group-hover:block"
                title="Delete this preset (clips using it keep their transition)"
              >
                <Trash2 size={11} />
              </button>,
            ),
          )}
        </div>
      ) : (
        <p className="text-[10px] text-ink-3">Transitions you save or create with AI show up here, ready for any cut.</p>
      )}
      <div className="rounded-[6px] border border-gold/40 bg-gold/5 p-1.5">
        <div className="mb-1 flex items-center gap-1 text-[11px] font-semibold text-gold">
          <Sparkles size={12} /> Create a transition with AI
        </div>
        <textarea
          value={desc}
          onChange={(e) => setDesc(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              create(false);
            }
          }}
          rows={2}
          placeholder={curDef ? 'Describe a new one, or how to change this one (e.g. “faster, with a red flash”)' : 'e.g. “the next clip slams down from the top with a screen shake and a red flash”'}
          className="field w-full resize-none px-1.5 py-1 text-[11px]"
          aria-label="Describe a transition"
        />
        <div className="mt-1 flex items-center gap-1.5">
          <button disabled={running || !desc.trim()} onClick={() => create(false)} className="flex h-6 items-center gap-1 rounded-[5px] bg-gold px-2 text-[11px] font-semibold text-black disabled:opacity-40" data-testid="ai-transition">
            <Wand2 size={11} /> {running && !changing.current ? `${job?.step ?? 'Designing'}…` : 'Create'}
          </button>
          {curDef && (
            <button disabled={running || !desc.trim()} onClick={() => create(true)} className="flex h-6 items-center gap-1 rounded-[5px] bg-raised px-2 text-[11px] text-ink-2 hover:text-ink disabled:opacity-40" title="Change the transition on this cut">
              <Pencil size={11} /> {running && changing.current ? 'Changing…' : 'Change this one'}
            </button>
          )}
        </div>
        {note && <p className="mt-1 text-[10px] leading-snug text-payoff">{note}</p>}
        {err && <p className="mt-1 text-[10px] text-rec">{err}</p>}
      </div>
    </div>
  );
}

// ── Colour looks ─────────────────────────────────────────────────────────────
const gradeEmpty = (g: Grade) => !g.color && !g.curves && !g.vignette && !g.wheels && !g.hsl && !g.lut;

/** Your saved colour looks (everything colour: adjustments, curves, wheels, HSL, vignette, LUT) for the selected clips. */
export function LookPresets({ ids }: { ids: string[] }) {
  const looks = usePresets('look');
  const invalidate = useInvalidatePresets();
  const live = useEdl((s) => s.live)!;
  const first = live.clips.find((c) => ids.includes(c.id));
  if (!first) return null;
  const g = gradeOf(first);
  return (
    <div className="space-y-1" data-testid="look-presets">
      <div className="flex items-center justify-between">
        <span className="text-[10px] font-bold uppercase tracking-wide text-ink-3">My looks</span>
        {!gradeEmpty(g) && (
          <SaveAs
            label="Save look"
            placeholder="Look name"
            testId="save-look"
            onSave={async (name) => {
              const clean = Object.fromEntries(Object.entries(g).filter(([, v]) => v != null));
              await api.savePreset({ kind: 'look', name, data: { grade: clean } });
              invalidate('look');
            }}
          />
        )}
      </div>
      {looks.length ? (
        <div className="flex flex-wrap gap-1">
          {looks.map((p) => (
            <span key={p.id} className="group flex h-6 items-center rounded-[6px] bg-raised text-[11px] text-ink-2">
              <button
                className="px-2 hover:text-gold"
                onClick={() => apply((e) => ({ ...e, clips: e.clips.map((c) => (ids.includes(c.id) ? withGrade(c, { color: undefined, curves: undefined, vignette: undefined, wheels: undefined, hsl: undefined, lut: undefined, ...(p.data.grade as Grade) }) : c)) }), `Look: ${p.name}`)}
              >
                {p.name}
              </button>
              <button
                onClick={async () => {
                  await api.deletePreset(p.id);
                  invalidate('look');
                }}
                className="hidden pr-1.5 text-ink-3 hover:text-rec group-hover:block"
                title="Delete this look"
              >
                <X size={10} />
              </button>
            </span>
          ))}
        </div>
      ) : (
        <p className="text-[10px] text-ink-3">Grade a clip, then “Save look” to reuse the whole grade on other clips and projects.</p>
      )}
    </div>
  );
}

// ── Text styles ──────────────────────────────────────────────────────────────
export function TextPresets({ c }: { c: Clip }) {
  const styles = usePresets('text');
  const invalidate = useInvalidatePresets();
  const st = textStyleOf(c);
  return (
    <div className="space-y-1" data-testid="text-presets">
      <div className="flex items-center justify-between">
        <span className="text-[10px] font-bold uppercase tracking-wide text-ink-3">My text styles</span>
        {st && (
          <SaveAs
            label="Save style"
            placeholder="Style name"
            testId="save-text-style"
            onSave={async (name) => {
              await api.savePreset({ kind: 'text', name, data: { textStyle: st } });
              invalidate('text');
            }}
          />
        )}
      </div>
      {styles.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {styles.map((p) => {
            const s = { ...TEXT_DEFAULT, ...(p.data.textStyle as object) } as typeof TEXT_DEFAULT;
            return (
              <span key={p.id} className="group flex h-7 items-center rounded-[6px] bg-raised text-[12px]">
                <button
                  className="px-2"
                  style={{ fontFamily: s.font, color: s.color, WebkitTextStroke: s.stroke && s.strokeWidth ? `0.6px ${s.stroke}` : undefined }}
                  onClick={() => apply(edit(c.id, (x) => ({ ...x, textStyle: { ...s } })), `Text style: ${p.name}`)}
                >
                  {p.name}
                </button>
                <button
                  onClick={async () => {
                    await api.deletePreset(p.id);
                    invalidate('text');
                  }}
                  className="hidden pr-1.5 text-ink-3 hover:text-rec group-hover:block"
                  title="Delete this style"
                >
                  <X size={10} />
                </button>
              </span>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ── Library panel ────────────────────────────────────────────────────────────
const KIND_LABEL: Record<PresetKind, string> = { transition: 'Transitions', look: 'Colour looks', text: 'Text styles', recipe: 'AI recipes', graphic: 'Graphics' };

/** Everything saved, in one place: rename, delete, and apply to the selected clips. */
export function PresetsPanel() {
  const all = useQuery({ queryKey: ['presets'], queryFn: () => api.presets() }).data ?? [];
  const qc = useQueryClient();
  const sel = useEdl((s) => s.selection);
  const live = useEdl((s) => s.live);
  const [renaming, setRenaming] = useState<string | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['presets'] });
  const applyTo = (p: Preset) => {
    if (!live) return;
    const ids = sel.length ? sel : [];
    if (p.kind === 'transition') {
      const d = p.data as Preset<'transition'>['data'];
      // every selected picture clip that has a clip before it (or every cut on V1 when nothing is selected)
      apply(
        (e) => ({
          ...e,
          clips: e.clips.map((c) =>
            (ids.length ? ids.includes(c.id) : c.lane === 'V1') && (c.lane === 'V1' || c.lane === 'V2') && c.src && e.clips.some((x) => x.lane === c.lane && Math.abs(x.start + x.duration - c.start) < 0.05)
              ? { ...c, transIn: { type: 'custom', duration: d.duration, def: d.def, preset: p.id } }
              : c,
          ),
        }),
        `Transition: ${p.name}${ids.length ? '' : ' on every cut'}`,
      );
    } else if (p.kind === 'look') apply((e) => ({ ...e, clips: e.clips.map((c) => (ids.includes(c.id) ? withGrade(c, (p.data as Preset<'look'>['data']).grade as Grade) : c)) }), `Look: ${p.name}`);
    else if (p.kind === 'graphic') {
      const d = p.data as Preset<'graphic'>['data'];
      addGraphic({ name: p.name, duration: d.duration, mg: { ...d.mg, name: p.name } });
    } else if (p.kind === 'text') apply((e) => ({ ...e, clips: e.clips.map((c) => (ids.includes(c.id) && c.text != null ? { ...c, textStyle: { ...TEXT_DEFAULT, ...((p.data as Preset<'text'>['data']).textStyle as object) } } : c)) }), `Text style: ${p.name}`);
  };
  return (
    <div className="space-y-3 p-2" data-testid="presets-panel">
      {!all.length && <p className="text-[12px] text-ink-3">Nothing saved yet. Save transitions, colour looks and text styles from the Inspector, or let the AI make transitions, graphics and recipes for you.</p>}
      {(Object.keys(KIND_LABEL) as PresetKind[]).map((k) => {
        const list = all.filter((p) => p.kind === k);
        if (!list.length) return null;
        return (
          <div key={k} className="space-y-1">
            <div className="text-[11px] font-bold uppercase tracking-wide text-ink-3">
              {KIND_LABEL[k]} · {list.length}
            </div>
            {list.map((p) => (
              <div key={p.id} className="group flex items-center gap-2 rounded-[6px] bg-panel px-1.5 py-1">
                {p.kind === 'transition' ? <TransThumb type="custom" def={(p.data as Preset<'transition'>['data']).def} w={48} h={27} /> : null}
                {renaming === p.id ? (
                  <input
                    autoFocus
                    defaultValue={p.name}
                    onKeyDown={async (e) => {
                      e.stopPropagation();
                      if (e.key === 'Enter') {
                        await api.patchPreset(p.id, { name: (e.target as HTMLInputElement).value || p.name });
                        setRenaming(null);
                        refresh();
                      }
                      if (e.key === 'Escape') setRenaming(null);
                    }}
                    onBlur={() => setRenaming(null)}
                    className="field h-6 flex-1 px-1.5 text-[12px]"
                  />
                ) : (
                  <span className="flex-1 truncate text-[12px] text-ink" title={p.kind === 'recipe' ? (p.data as Preset<'recipe'>['data']).command : p.name}>
                    {p.name}
                    {p.source === 'ai' && <Sparkles size={10} className="ml-1 inline text-gold" />}
                  </span>
                )}
                {p.kind !== 'recipe' && (
                  <button
                    onClick={() => applyTo(p)}
                    disabled={p.kind !== 'transition' && p.kind !== 'graphic' && !sel.length}
                    className="rounded-[5px] bg-raised px-1.5 py-0.5 text-[10px] text-ink-2 hover:text-gold disabled:opacity-30"
                    title={p.kind === 'transition' ? (sel.length ? 'Put on the selected clips’ cuts' : 'Put on every cut of the main video') : 'Apply to the selected clips'}
                  >
                    {p.kind === 'transition' && !sel.length ? 'Every cut' : p.kind === 'graphic' ? 'Add' : 'Apply'}
                  </button>
                )}
                <button onClick={() => setRenaming(p.id)} className="hidden text-ink-3 hover:text-ink group-hover:block" title="Rename">
                  <Pencil size={11} />
                </button>
                <button
                  onClick={async () => {
                    await api.deletePreset(p.id);
                    refresh();
                  }}
                  className="hidden text-ink-3 hover:text-rec group-hover:block"
                  title="Delete"
                >
                  <Trash2 size={11} />
                </button>
              </div>
            ))}
          </div>
        );
      })}
    </div>
  );
}
