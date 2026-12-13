import { MgSection } from './Graphics';
import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Bot, Film, Image as ImageIcon, Layers, Music, Plus, Trash2, Upload, Wand2 } from 'lucide-react';
import { addClips, deleteClips, LANE_INFO, newId, updateClip, type Clip } from '@shared/edl';
import type { Asset, AssetKind } from '@shared/types';
import { api } from '../../lib/api';
import { apply, useEdl } from '../../lib/edlStore';
import { Button, cx } from '../../ui';
import { PresetsPanel } from './Presets';
import { LEAK_IDS, LEAK_PALETTES, VFX, VFX_ANIMS, type VfxKind } from '@shared/vfx';
import { freeOverlayLane, isPicture } from '@shared/edl';
import { AudioSection, ColorSection, CropSection, KeySection, MatteSection, CurvesSection, HslSection, LutSection, VignetteSection, WheelsSection, SpeedSection, TextSection, TransformSection, TransitionSection } from './ClipProps';

type PanelTab = 'decisions' | 'media' | 'inspector' | 'presets';

export function SidePanel({ sessionId, tab: editorTab }: { sessionId: string | null; tab: 'reel' | 'pip' }) {
  const selection = useEdl((s) => s.selection);
  const [tab, setTab] = useState<PanelTab>('media');
  const first = selection[0];
  useEffect(() => {
    if (first) setTab('inspector');
  }, [first]);
  const active = tab;
  return (
    <div className="flex h-full flex-col overflow-hidden rounded-[8px] border border-line bg-panel-2">
      {editorTab === 'pip' && <PipControls />}
      <div className="flex shrink-0 gap-1 border-b border-line p-1">
        {(
          [
            ['media', 'Media'],
            ['inspector', 'Inspector'],
            ['presets', 'Presets'],
            ['decisions', 'AI log'],
          ] as const
        ).map(([id, label]) => (
          <button key={id} onClick={() => setTab(id)} className={cx('h-7 flex-1 rounded-[6px] text-[11px] font-semibold', active === id ? 'bg-raised text-gold' : 'text-ink-3 hover:text-ink')}>
            {label}
          </button>
        ))}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {active === 'decisions' && <Decisions />}
        {active === 'media' && <MediaBin sessionId={sessionId} />}
        {active === 'inspector' && <Inspector />}
        {active === 'presets' && <PresetsPanel />}
      </div>
    </div>
  );
}

function PipControls() {
  const live = useEdl((s) => s.live)!;
  return (
    <div className="flex items-center gap-1.5 border-b border-line p-2 text-[11px] text-ink-2">
      PiP face cam
      {(['tl', 'tr', 'bl', 'br'] as const).map((c) => (
        <button
          key={c}
          onClick={() => apply((e) => ({ ...e, pip: { ...e.pip, corner: c } }), 'PiP corner')}
          className={cx('h-6 w-7 rounded-[5px] text-[10px] font-bold uppercase', live.pip.corner === c ? 'btn-gold' : 'btn-dark')}
        >
          {c}
        </button>
      ))}
      <input
        type="range"
        min={0.18}
        max={0.5}
        step={0.01}
        value={live.pip.size}
        onChange={(e) => apply((x) => ({ ...x, pip: { ...x.pip, size: Number(e.target.value) } }), 'PiP size')}
        className="w-16 accent-[var(--color-gold)]"
        title="PiP size"
      />
    </div>
  );
}

function Decisions() {
  const live = useEdl((s) => s.live)!;
  if (!live.decisions.length)
    return (
      <p className="p-2 text-[12px] leading-relaxed text-ink-3">
        Press <b className="text-gold">AutoCut</b>. Claude picks the best take of every line, the camera, punch-ins, b-roll, titles, SFX and music, and explains each choice here. Every change is one
        undo step.
      </p>
    );
  return (
    <div className="space-y-1.5">
      {live.decisions.map((d) => (
        <div key={d.id} className="rounded-[7px] border border-line bg-panel p-2 text-[12px] leading-snug">
          <div className="mb-0.5 flex items-center gap-1 text-[10px] font-bold uppercase tracking-wide text-ink-3">
            {d.by === 'claude' ? <Bot size={11} className="text-gold" /> : <Wand2 size={11} />} {d.by}
          </div>
          {d.summary}
        </div>
      ))}
    </div>
  );
}

const KIND_ICON: Record<string, React.ReactNode> = { overlay: <Layers size={13} />, screen: <Film size={13} />, broll: <Film size={13} />, image: <ImageIcon size={13} />, music: <Music size={13} />, sfx: <Music size={13} />, take: <Film size={13} /> };

function MediaBin({ sessionId }: { sessionId: string | null }) {
  const qc = useQueryClient();
  const assets = useQuery({ queryKey: ['assets'], queryFn: () => api.assets('broll,screen,music,sfx,image,overlay') });
  const takes = useQuery({ queryKey: ['takes', sessionId], queryFn: () => api.takes(sessionId!), enabled: !!sessionId });
  const file = useRef<HTMLInputElement>(null);
  const [kind, setKind] = useState<AssetKind>('screen');
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState(false);

  const upload = async (files: FileList | File[]) => {
    setBusy(true);
    try {
      for (const f of Array.from(files)) await api.uploadAsset(f, kind === 'overlay' ? 'overlay' : f.type.startsWith('audio') ? 'music' : f.type.startsWith('image') ? 'image' : kind);
      qc.invalidateQueries({ queryKey: ['assets'] });
    } finally {
      setBusy(false);
    }
  };

  const addAsset = (a: Asset) => {
    const t = useEdl.getState().playhead;
    const still = /\.(png|jpe?g|webp|gif)$/i.test(a.url);
    const dur = still ? 3 : Math.max(0.1, a.duration ?? 3);
    // overlays go on the first overlay track that's free there
    const live = useEdl.getState().live!;
    const lane = a.kind === 'music' ? 'A2' : a.kind === 'sfx' ? 'A3' : a.kind === 'overlay' ? freeOverlayLane(live, t, dur) : 'V2';
    // overlays play whole, full frame, mixed in with screen (black disappears)
    const clip: Clip = { id: newId(), lane, start: t, duration: lane === 'V2' ? Math.min(dur, 5) : dur, src: a.url, in: 0, name: a.name, muted: isPicture(lane) ? true : undefined };
    if (a.kind === 'overlay') clip.blend = still && a.url.toLowerCase().endsWith('.png') ? 'normal' : 'screen';
    if (lane === 'A2') Object.assign(clip, { gain: -16, duck: true });
    if (lane === 'A3') Object.assign(clip, { gain: -10 });
    apply((e) => addClips(e, [clip]), `Add ${a.name}`);
  };

  const addMain = (a: Asset) => {
    const dur = Math.max(0.1, a.duration ?? 3);
    const t = useEdl.getState().playhead;
    const link = newId();
    apply(
      (e) =>
        addClips(e, [
          { id: newId(), lane: 'V1', start: t, duration: dur, src: a.url, in: 0, muted: true, linkId: link, name: a.name },
          ...(a.hasAudio ? [{ id: newId(), lane: 'A1' as const, start: t, duration: dur, src: a.url, in: 0, linkId: link, name: `${a.name} audio` }] : []),
        ]),
      `Add ${a.name} as main video`,
    );
  };

  const addTake = (src: string, dur: number, label: string) => {
    const t = useEdl.getState().playhead;
    const link = newId();
    apply(
      (e) =>
        addClips(e, [
          { id: newId(), lane: 'V1', start: t, duration: dur, src, in: 0, muted: true, linkId: link, name: label },
          { id: newId(), lane: 'A1', start: t, duration: dur, src, in: 0, linkId: link, name: `${label} voice` },
        ]),
      `Add ${label}`,
    );
  };

  const list = assets.data ?? [];
  return (
    <div
      className={cx('space-y-2 rounded-[6px]', drag && 'outline-dashed outline-2 outline-gold')}
      onDragOver={(e) => {
        e.preventDefault();
        setDrag(true);
      }}
      onDragLeave={() => setDrag(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDrag(false);
        if (e.dataTransfer.files.length) upload(e.dataTransfer.files);
      }}
    >
      <div className="flex gap-1.5">
        <select value={kind} onChange={(e) => setKind(e.target.value as AssetKind)} className="field h-8 flex-1 px-2 text-[12px]" aria-label="Import as">
          <option value="screen">Screen recording</option>
          <option value="broll">B-roll</option>
          <option value="music">Music</option>
          <option value="sfx">SFX</option>
          <option value="image">Image</option>
          <option value="overlay">Overlay (light leak, burn, dust…)</option>
        </select>
        <Button size="sm" className="h-8" onClick={() => file.current?.click()} disabled={busy}>
          <Upload size={13} /> {busy ? 'Importing…' : 'Import'}
        </Button>
        <input ref={file} type="file" multiple hidden accept="video/*,audio/*,image/*" onChange={(e) => e.target.files && upload(e.target.files)} />
      </div>
      <p className="text-[11px] text-ink-3">Drop files here. Name them by what they show (e.g. “Calendar app, week view”): Claude matches b-roll to shots by name and note.</p>

      {(takes.data ?? []).filter((t) => t.status === 'ready').length > 0 && <div className="pt-1 text-[11px] font-bold uppercase tracking-wide text-ink-3">Takes</div>}
      {(takes.data ?? [])
        .filter((t) => t.status === 'ready')
        .flatMap((t) => t.files.map((f) => ({ t, f })))
        .map(({ t, f }) => (
          <Row key={`${t.id}-${f.cam}`} icon={KIND_ICON.take} name={`Take ${t.idx} · cam ${f.cam}`} sub={`${t.duration.toFixed(1)} s`} onAdd={() => addTake(f.mp4!, t.duration, `Take ${t.idx}`)} />
        ))}

      {(['screen', 'broll', 'overlay', 'image', 'music', 'sfx'] as const).map((k) => {
        const items = list.filter((a) => a.kind === k);
        if (!items.length) return null;
        return (
          <div key={k} className="space-y-1">
            <div className="pt-1 text-[11px] font-bold uppercase tracking-wide text-ink-3">{{ screen: 'Screen recordings', broll: 'B-roll', overlay: 'Overlays', image: 'Images', music: 'Music', sfx: 'SFX' }[k]}</div>
            {items.map((a) => (
              <Row
                key={a.id}
                icon={KIND_ICON[a.kind]}
                thumb={a.thumb}
                name={a.name}
                sub={`${a.duration ? `${a.duration.toFixed(1)} s` : ''}${a.note ? ` · ${a.note}` : ''}`}
                onAdd={() => addAsset(a)}
                onMain={(a.kind === 'broll' || a.kind === 'screen') && a.width ? () => addMain(a) : undefined}
                onNote={
                  a.builtin
                    ? undefined
                    : () => {
                        const n = prompt('What does it show? (helps Claude place it)', a.note);
                        if (n != null) api.patchAsset(a.id, { note: n }).then(() => qc.invalidateQueries({ queryKey: ['assets'] }));
                      }
                }
                onDelete={a.builtin ? undefined : () => confirm(`Delete “${a.name}”?`) && api.deleteAsset(a.id).then(() => qc.invalidateQueries({ queryKey: ['assets'] }))}
              />
            ))}
          </div>
        );
      })}
    </div>
  );
}

function Row({ icon, thumb, name, sub, onAdd, onMain, onNote, onDelete }: { icon: React.ReactNode; thumb?: string | null; name: string; sub: string; onAdd(): void; onMain?(): void; onNote?(): void; onDelete?(): void }) {
  return (
    <div className="group flex items-center gap-2 rounded-[6px] bg-panel px-1.5 py-1">
      {thumb ? <img src={thumb} alt="" className="h-9 w-6 rounded-[3px] object-cover" /> : <span className="grid h-9 w-6 place-items-center text-ink-3">{icon}</span>}
      <div className="min-w-0 flex-1">
        <div className="truncate text-[12px]" title={name}>
          {name}
        </div>
        <div className="truncate text-[10px] text-ink-3">{sub}</div>
      </div>
      {onNote && (
        <button onClick={onNote} className="hidden text-[10px] text-ink-3 hover:text-gold group-hover:block" title="Describe it">
          note
        </button>
      )}
      {onDelete && (
        <button onClick={onDelete} className="hidden text-ink-3 hover:text-rec group-hover:block" title="Delete">
          <Trash2 size={12} />
        </button>
      )}
      {onMain && (
        <button onClick={onMain} className="btn-dark h-7 rounded-[6px] px-1.5 text-[10px] font-semibold" title="Add as the main video (V1 picture + A1 sound) at the playhead, e.g. gameplay">
          main
        </button>
      )}
      <button onClick={onAdd} className="btn-dark grid h-7 w-7 place-items-center rounded-[6px]" title="Add at playhead (V2 overlay)">
        <Plus size={13} />
      </button>
    </div>
  );
}

function FxInspector({ c, upd }: { c: Clip; upd(p: Partial<Clip>, label?: string): void }) {
  const fx = c.fx!;
  const set = (patch: Record<string, unknown>) => upd({ fx: { ...fx, ...patch } as Clip['fx'] }, 'Edit effect');
  const n = (label: string, v: number, k: string, step = 0.01, min = 0, max = 1) => (
    <label className="flex items-center justify-between gap-2 text-[12px] text-ink-2">
      {label}
      <input
        type="number"
        step={step}
        min={min}
        max={max}
        defaultValue={v}
        key={`${c.id}-${k}-${v}`}
        onBlur={(e) => {
          const x = Number(e.target.value);
          if (Number.isFinite(x) && x !== v) set({ [k]: Math.max(min, Math.min(max, x)) });
        }}
        className="field h-7 w-24 px-2 text-right font-mono text-[12px]"
      />
    </label>
  );
  return (
    <div className="space-y-1.5 rounded-[7px] border border-line bg-panel p-2">
      <div className="text-[11px] font-bold uppercase tracking-wide text-ink-3">
        {fx.type === 'flash' && (fx.track?.length || fx.mask) ? `highlight${fx.mask ? ' · follows its shape' : ' · follows it'}` : fx.type === 'vfx' ? 'effect' : fx.type}
      </div>
      {'x' in fx && n('X (0–1)', fx.x, 'x')}
      {'y' in fx && n('Y (0–1)', fx.y, 'y')}
      {fx.type === 'sticker' && n('Size', fx.size, 'size', 0.01, 0.02, 0.6)}
      {fx.type === 'counter' && n('Size', fx.size, 'size', 0.01, 0.02, 0.3)}
      {fx.type === 'text' && n('Size (px)', fx.size, 'size', 2, 16, 300)}
      {fx.type === 'flash' && (fx.track?.length || fx.mask || fx.region) && (
        <label className="flex items-center justify-between gap-2 text-[12px] text-ink-2">
          Look
          <select value={fx.style} onChange={(e) => set({ style: e.target.value })} className="field h-7 w-32 px-2 text-[12px]" aria-label="Highlight look">
            <option value="outline">Outline</option>
            <option value="fill">See-through fill</option>
          </select>
        </label>
      )}
      {fx.type === 'flash' && n('Blinks (0 = steady)', fx.count, 'count', 1, 0, 20)}
      {fx.type === 'flash' && n('Opacity', fx.opacity, 'opacity', 0.05, 0.05, 1)}
      {fx.type === 'vfx' && (
        <>
          <label className="flex items-center justify-between gap-2 text-[12px] text-ink-2">
            Effect
            <select value={fx.kind} onChange={(e) => upd({ fx: { ...fx, kind: e.target.value as VfxKind }, name: VFX.find((v) => v.id === e.target.value)?.label }, 'Change effect')} className="field h-7 w-36 px-2 text-[12px]" aria-label="Effect">
              {VFX.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.label}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-2 text-[12px] text-ink-2">
            Strength
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              defaultValue={fx.amount}
              key={`${c.id}-amt-${fx.amount}`}
              onPointerUp={(e) => set({ amount: Number((e.target as HTMLInputElement).value) })}
              onKeyUp={(e) => set({ amount: Number((e.target as HTMLInputElement).value) })}
              className="flex-1 accent-[var(--color-gold,#d4a72c)]"
              aria-label="Effect strength"
            />
            <span className="w-9 text-right font-mono">{Math.round(fx.amount * 100)}%</span>
          </label>
          <label className="flex items-center justify-between gap-2 text-[12px] text-ink-2">
            Animation
            <select value={fx.anim ?? 'steady'} onChange={(e) => set({ anim: e.target.value === 'steady' ? undefined : e.target.value })} className="field h-7 w-36 px-2 text-[12px]" aria-label="Effect animation">
              {VFX_ANIMS.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.label}
                </option>
              ))}
            </select>
          </label>
          {fx.anim === 'pulse' && n('Pulses per second', fx.rate ?? 2, 'rate', 0.25, 0.1, 16)}
          {fx.kind === 'leak' && (
            <div className="flex flex-wrap items-center gap-1 text-[12px] text-ink-2">
              <span className="mr-1">Colours</span>
              {LEAK_IDS.map((pid) => (
                <button
                  key={pid}
                  onClick={() => set({ palette: pid })}
                  title={pid}
                  className={cx('h-6 w-9 rounded-[5px] border', (fx.palette ?? 'warm') === pid ? 'border-gold' : 'border-line')}
                  style={{ background: `linear-gradient(90deg, ${LEAK_PALETTES[pid].join(',')})` }}
                />
              ))}
            </div>
          )}
          <p className="text-[10px] text-ink-3">{VFX.find((v) => v.id === fx.kind)?.hint}. Works on everything underneath while it’s on the timeline; trim it on X1 to choose when.</p>
        </>
      )}
      {fx.type === 'zoom' && n('Scale', fx.scale, 'scale', 0.05, 1.02, 3)}
      {fx.type === 'shake' && n('Intensity', fx.intensity, 'intensity', 0.002, 0.002, 0.08)}
      {(fx.type === 'text' || fx.type === 'flash') && (
        <label className="flex items-center justify-between gap-2 text-[12px] text-ink-2">
          Colour
          <input type="color" value={fx.color} onChange={(e) => set({ color: e.target.value })} className="h-7 w-12 bg-transparent" />
        </label>
      )}
      {fx.type === 'text' && (
        <input defaultValue={fx.text} key={c.id} onBlur={(e) => e.target.value !== fx.text && set({ text: e.target.value })} className="field h-8 w-full px-2 text-[13px]" />
      )}
      {fx.type === 'sticker' && (
        <input defaultValue={fx.label ?? ''} key={`${c.id}-l`} placeholder="Label (e.g. +1)" onBlur={(e) => set({ label: e.target.value || undefined })} className="field h-8 w-full px-2 text-[13px]" />
      )}
      {(fx.type === 'sticker' || fx.type === 'text') && (
        <select value={fx.anim} onChange={(e) => set({ anim: e.target.value })} className="field h-8 w-full px-2 text-[12px]">
          <option value="float">Float up + fade</option>
          <option value="pop">Pop in</option>
          <option value="none">No animation</option>
        </select>
      )}
      {fx.type === 'flash' && fx.region && (
        <button onClick={() => set({ region: null })} className="text-[11px] text-ink-3 underline hover:text-ink">
          Use the whole frame instead of the region
        </button>
      )}
    </div>
  );
}

function Inspector() {
  const live = useEdl((s) => s.live)!;
  const sel = useEdl((s) => s.selection);
  const c = live.clips.find((x) => x.id === sel[0]);
  if (!c) return <p className="p-2 text-[12px] text-ink-3">Select a clip. Drag a box on the timeline, or Ctrl/Shift-click, to select several.</p>;
  if (sel.length > 1) {
    const many = live.clips.filter((x) => sel.includes(x.id));
    const pics = many.filter((x) => isPicture(x.lane) && x.src);
    return (
      <div className="space-y-2" data-testid="multi-inspector">
        <div className="text-[13px] font-semibold">{many.length} clips selected</div>
        <p className="text-[11px] text-ink-3">Drag any of them to move them together. Del deletes them all. Changes below apply to every selected picture clip.</p>
        {pics.length > 0 && (
          <>
            <ColorSection ids={pics.map((x) => x.id)} />
            <WheelsSection ids={pics.map((x) => x.id)} />
            <CurvesSection ids={pics.map((x) => x.id)} />
            <HslSection ids={pics.map((x) => x.id)} />
            <LutSection ids={pics.map((x) => x.id)} />
            <VignetteSection ids={pics.map((x) => x.id)} />
          </>
        )}
        <Button size="sm" variant="ghost" className="text-rec" onClick={() => apply((e) => deleteClips(e, sel), `Delete ${many.length} clips`)}>
          <Trash2 size={13} /> Delete {many.length} clips
        </Button>
      </div>
    );
  }
  const info = LANE_INFO[c.lane];
  const upd = (patch: Partial<Clip>, label = 'Edit clip') => apply((e) => updateClip(e, c.id, patch), label);
  const num = (label: string, value: number | undefined, onChange: (n: number) => void, step = 0.01) => (
    <label className="flex items-center justify-between gap-2 text-[12px] text-ink-2">
      {label}
      <input
        type="number"
        step={step}
        defaultValue={value?.toFixed(2)}
        key={`${c.id}-${label}-${value}`}
        onBlur={(e) => {
          const n = Number(e.target.value);
          if (Number.isFinite(n) && n !== value) onChange(n);
        }}
        className="field h-7 w-24 px-2 text-right font-mono text-[12px]"
      />
    </label>
  );
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <span className="h-3 w-3 rounded-[3px]" style={{ background: info.color }} />
        <span className="text-[13px] font-semibold">
          {c.lane} {info.name}
          {c.shot ? ` · shot ${c.shot}` : ''}
        </span>
      </div>
      {(c.lane === 'T2' || c.lane === 'G1') && !c.mg && <TextSection c={c} />}
      {c.mg && <MgSection c={c} />}
      {((info.kind === 'video' && (c.src || c.lane === 'V1')) || c.lane === 'T2' || c.lane === 'G1') && (
        <TransformSection c={c} partner={c.linkId ? live.clips.find((x) => x.linkId === c.linkId && x.lane === 'A1') : undefined} />
      )}
      {((isPicture(c.lane) && c.src) || c.fx?.type === 'adjust') && (
        <>
          <ColorSection ids={[c.id]} />
          <WheelsSection ids={[c.id]} />
          <CurvesSection ids={[c.id]} />
          <HslSection ids={[c.id]} />
          <LutSection ids={[c.id]} />
          <VignetteSection ids={[c.id]} />
        </>
      )}
      {isPicture(c.lane) && c.src && <CropSection c={c} />}
      {isPicture(c.lane) && c.src && !/\.(png|jpe?g|webp|gif)$/i.test(c.src) && <KeySection c={c} />}
      {isPicture(c.lane) && c.src && <MatteSection c={c} />}
      {isPicture(c.lane) && c.src && <TransitionSection c={c} />}
      {info.kind === 'audio' && <AudioSection c={c} />}
      {c.src && (info.kind === 'audio' || (info.kind === 'video' && !/\.(png|jpe?g|webp|gif)$/i.test(c.src))) && <SpeedSection c={c} />}
      {num('Start (s)', c.start, (n) => upd({ start: Math.max(0, n) }, 'Move clip'))}
      {num('Duration (s)', c.duration, (n) => n > 0 && upd({ duration: n }, 'Trim clip'))}
      {c.in != null && num('Source in (s)', c.in, (n) => upd({ in: Math.max(0, n) }, 'Slip clip'))}
      {info.kind === 'audio' && num('Gain (dB)', c.gain ?? 0, (n) => upd({ gain: Math.max(-60, Math.min(12, n)) }, 'Gain'), 0.5)}
      {c.lane === 'A2' && (
        <label className="flex items-center gap-2 text-[12px] text-ink-2">
          <input type="checkbox" checked={c.duck !== false} onChange={(e) => upd({ duck: e.target.checked }, 'Ducking')} /> Duck under voice
        </label>
      )}
      {info.kind === 'video' && c.src && (
        <label className="flex items-center gap-2 text-[12px] text-ink-2">
          <input type="checkbox" checked={!!c.punchIn} onChange={(e) => upd({ punchIn: e.target.checked ? 1.15 : undefined }, 'Punch-in')} /> Punch-in (15 % zoom)
        </label>
      )}
      {c.lane === 'T1' && (
        <label className="block space-y-1 text-[12px] text-ink-2">
          Caption words (timing is kept per word where the count matches)
          <input
            defaultValue={(c.words ?? []).map((w) => w.w).join(' ') || c.text}
            key={c.id}
            onBlur={(e) => {
              const ws = e.target.value.trim().split(/\s+/).filter(Boolean);
              const old = c.words ?? [];
              const words =
                ws.length === old.length ? old.map((w, i) => ({ ...w, w: ws[i] })) : ws.map((w, i) => ({ w, start: (i * c.duration) / ws.length, end: ((i + 1) * c.duration) / ws.length }));
              upd({ words, text: undefined }, 'Edit caption');
            }}
            className="field h-8 w-full px-2 text-[13px]"
          />
        </label>
      )}
      {c.fx && <FxInspector c={c} upd={upd} />}
      {c.group && (
        <Button
          size="sm"
          variant="ghost"
          className="text-rec"
          onClick={() => {
            const n = live.clips.filter((x) => x.group === c.group).length;
            if (confirm(`Delete all ${n} clips this AI edit created?`)) apply((e) => deleteClips(e, e.clips.filter((x) => x.group === c.group).map((x) => x.id)), 'Delete AI edit');
          }}
        >
          <Trash2 size={13} /> Delete this whole AI edit ({live.clips.filter((x) => x.group === c.group).length} clips)
        </Button>
      )}
      {c.placeholder && (
        <div className="rounded-[6px] border border-dashed border-gold/60 p-2 text-[12px] text-gold">
          Still to capture: {c.placeholder}. Import it in Media, then add it here, or re-run AutoCut.
        </div>
      )}
      <Button size="sm" variant="ghost" className="text-rec" onClick={() => apply((e) => deleteClips(e, [c.id]), 'Delete')}>
        <Trash2 size={13} /> Delete clip
      </Button>
    </div>
  );
}
