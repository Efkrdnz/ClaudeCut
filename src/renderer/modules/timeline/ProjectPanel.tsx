import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Film, Image as ImageIcon, Layers, Mic, Music, Plus, Search, Trash2, Upload, Pencil, Clapperboard } from 'lucide-react';
import type { Asset, AssetKind } from '@shared/types';
import { addClips, newId, type LaneId } from '@shared/edl';
import { placeAsset } from '@shared/place';
import { api } from '../../lib/api';
import { apply, useEdl } from '../../lib/edlStore';
import { useUi } from '../../lib/store';
import { cx } from '../../ui';
import { VoicePanel } from './VoiceTools';

export const ASSET_MIME = 'application/x-ark-asset';
const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;

const KIND_LABEL: Record<string, string> = { broll: 'Video', screen: 'Screen rec', overlay: 'Overlay', image: 'Image', music: 'Music', voice: 'Voice', sfx: 'SFX' };
const KIND_ICON: Record<string, React.ReactNode> = {
  overlay: <Layers size={13} />,
  screen: <Film size={13} />,
  broll: <Film size={13} />,
  image: <ImageIcon size={13} />,
  music: <Music size={13} />,
  sfx: <Music size={13} />,
  voice: <Mic size={13} />,
};

/** Put media on the open timeline (at t, or the playhead); a lane comes from a drop. Says why if it can't. */
export function putOnTimeline(a: Asset, t?: number, lane?: LaneId | null): string | null {
  const live = useEdl.getState().live;
  if (!live) return 'Open a sequence first.';
  const r = placeAsset(live, a, t ?? useEdl.getState().playhead, lane);
  if ('error' in r) return r.error;
  apply(() => r.edl, r.label);
  return null;
}

/** Import files into the project's media; returns what was imported. */
export async function importFiles(files: File[], projectId: string | null, qc: ReturnType<typeof useQueryClient>, onEach?: (name: string) => void) {
  const out: Asset[] = [];
  for (const f of files) {
    onEach?.(f.name);
    out.push(await api.uploadAsset(f, undefined, projectId));
  }
  qc.invalidateQueries({ queryKey: ['assets'] });
  return out;
}

/** Sequences of the project: open, add, rename, delete. */
export function Sequences() {
  const { projectId, selectedTimelineId, selectTimeline, selectedPlanId } = useUi();
  const qc = useQueryClient();
  const [q, setQ] = useState('');
  const [renaming, setRenaming] = useState<string | null>(null);
  const { data = [] } = useQuery({ queryKey: ['timelines', projectId], queryFn: () => api.timelines(projectId ?? undefined), enabled: !!projectId });
  const list = useMemo(() => data.filter((t) => t.name.toLowerCase().includes(q.toLowerCase())), [data, q]);
  const refresh = () => qc.invalidateQueries({ queryKey: ['timelines', projectId] });
  // lengths change as you edit
  const savedAt = useEdl((s) => s.savedAt);
  useEffect(() => {
    if (savedAt) qc.invalidateQueries({ queryKey: ['timelines', projectId] });
  }, [savedAt, projectId, qc]);
  const add = async () => {
    if (!projectId) return;
    const names = new Set(data.map((t) => t.name));
    let n = data.length + 1;
    while (names.has(`Sequence ${n}`)) n++;
    const r = await api.createTimeline(projectId, `Sequence ${n}`);
    await refresh();
    selectTimeline(r.id);
    setRenaming(r.id);
  };
  const remove = async (id: string, name: string) => {
    if (!confirm(`Delete the sequence “${name}”? Its media stays in the project.`)) return;
    await api.deleteTimeline(id);
    if (id === selectedTimelineId) selectTimeline(data.find((t) => t.id !== id)?.id ?? null);
    refresh();
  };
  return (
    <div className="flex min-h-0 flex-col" data-testid="sequences">
      <div className="flex items-center gap-1.5 px-2.5 pb-1.5 pt-2.5">
        <span className="flex-1 text-[11px] font-bold uppercase tracking-wide text-ink-3">Sequences</span>
        {data.length > 4 && (
          <div className="field flex h-7 w-24 items-center gap-1 px-1.5">
            <Search size={12} className="text-ink-3" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find" className="h-full min-w-0 flex-1 bg-transparent text-[12px] outline-none" />
          </div>
        )}
        <button onClick={add} title="New sequence" data-testid="new-sequence" className="btn-dark grid h-7 w-7 place-items-center rounded-[6px]">
          <Plus size={14} />
        </button>
      </div>
      <div className="max-h-[30vh] min-h-0 space-y-0.5 overflow-y-auto px-2 pb-2">
        {list.map((t) => (
          <div
            key={t.id}
            data-testid={`seq-${t.id}`}
            onClick={() => selectTimeline(t.id)}
            onDoubleClick={() => setRenaming(t.id)}
            className={cx(
              'group flex cursor-pointer items-center gap-2 rounded-[7px] border px-2 py-1.5',
              t.id === selectedTimelineId && !selectedPlanId ? 'gold-outline border-gold bg-raised' : 'border-transparent bg-panel-2 hover:bg-raised',
            )}
          >
            <Clapperboard size={13} className={t.id === selectedTimelineId && !selectedPlanId ? 'text-gold' : 'text-ink-3'} />
            <div className="min-w-0 flex-1">
              {renaming === t.id ? (
                <input
                  autoFocus
                  defaultValue={t.name}
                  aria-label="Sequence name"
                  className="field h-6 w-full px-1 text-[12px]"
                  onClick={(e) => e.stopPropagation()}
                  onFocus={(e) => e.target.select()}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                    if (e.key === 'Escape') setRenaming(null);
                  }}
                  onBlur={async (e) => {
                    const v = e.target.value.trim();
                    setRenaming(null);
                    if (v && v !== t.name) {
                      await api.renameTimeline(t.id, v);
                      refresh();
                    }
                  }}
                />
              ) : (
                <div className={cx('truncate text-[12px] font-semibold', t.id === selectedTimelineId && 'text-gold')}>{t.name}</div>
              )}
              <div className="flex items-center gap-2 font-mono text-[10px] text-ink-3">
                {fmt(t.duration)}
                {t.rec && <span className="rounded-[3px] bg-rec px-1 font-sans text-[9px] font-bold text-white">REC</span>}
              </div>
            </div>
            <button
              title="Rename"
              onClick={(e) => {
                e.stopPropagation();
                setRenaming(t.id);
              }}
              className="hidden text-ink-3 hover:text-gold group-hover:block"
            >
              <Pencil size={12} />
            </button>
            <button
              title="Delete sequence"
              data-testid={`seq-del-${t.id}`}
              onClick={(e) => {
                e.stopPropagation();
                remove(t.id, t.name);
              }}
              className="hidden text-ink-3 hover:text-rec group-hover:block"
            >
              <Trash2 size={12} />
            </button>
          </div>
        ))}
        {!data.length && <p className="px-1 py-2 text-[12px] text-ink-3">No sequences. Press + to make one.</p>}
      </div>
    </div>
  );
}

/** The project's media: import anything, drag onto the timeline, double-click to add at the playhead. */
export function MediaBin({ sessionId }: { sessionId: string | null }) {
  const { projectId } = useUi();
  const qc = useQueryClient();
  const [all, setAll] = useState(false);
  const [q, setQ] = useState('');
  const assets = useQuery({ queryKey: ['assets', 'bin', all ? null : projectId], queryFn: () => api.assets('broll,screen,music,voice,sfx,image,overlay', all ? null : projectId) });
  const [voice, setVoice] = useState(false);
  const takes = useQuery({ queryKey: ['takes', sessionId], queryFn: () => api.takes(sessionId!), enabled: !!sessionId });
  const file = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [drag, setDrag] = useState(false);
  const hasLive = useEdl((s) => !!s.live);

  const upload = async (files: File[]) => {
    setErr(null);
    try {
      await importFiles(files, projectId, qc, (n) => setBusy(`Importing ${n}…`));
    } catch (x) {
      setErr((x as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const add = (a: Asset) => setErr(putOnTimeline(a));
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

  const list = (assets.data ?? []).filter((a) => !q || `${a.name} ${a.note}`.toLowerCase().includes(q.toLowerCase()));
  const own = list.filter((a) => !a.builtin);
  const builtins = list.filter((a) => a.builtin);
  const ready = (takes.data ?? []).filter((t) => t.status === 'ready');

  const row = (a: Asset) => (
    <div
      key={a.id}
      draggable
      data-testid={`asset-${a.id}`}
      onDragStart={(e) => {
        e.dataTransfer.setData(ASSET_MIME, JSON.stringify(a));
        e.dataTransfer.effectAllowed = 'copy';
      }}
      onDoubleClick={() => add(a)}
      title={`${a.name}\nDrag onto a track, or double-click to add at the playhead`}
      className="group flex cursor-grab items-center gap-2 rounded-[6px] bg-panel px-1.5 py-1 active:cursor-grabbing"
    >
      {a.thumb ? <img src={a.thumb} alt="" draggable={false} className="h-8 w-12 shrink-0 rounded-[3px] object-cover" /> : <span className="grid h-8 w-12 shrink-0 place-items-center rounded-[3px] bg-panel-2 text-ink-3">{KIND_ICON[a.kind]}</span>}
      <div className="min-w-0 flex-1">
        <div className="truncate text-[12px]">{a.name}</div>
        <div className="flex items-center gap-1 truncate text-[10px] text-ink-3">
          {a.builtin ? (
            <span>{KIND_LABEL[a.kind]}</span>
          ) : (
            <select
              value={a.kind}
              aria-label="Type"
              title="What it is (helps Claude and picks the usual track)"
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => api.patchAsset(a.id, { kind: e.target.value as AssetKind }).then(() => qc.invalidateQueries({ queryKey: ['assets'] }))}
              className="-ml-0.5 cursor-pointer bg-transparent text-[10px] text-ink-3 outline-none hover:text-ink"
            >
              {Object.entries(KIND_LABEL).map(([k, l]) => (
                <option key={k} value={k}>
                  {l}
                </option>
              ))}
            </select>
          )}
          {a.duration ? <span>· {a.duration.toFixed(1)} s</span> : null}
          {a.note ? <span className="truncate">· {a.note}</span> : null}
        </div>
      </div>
      {!a.builtin && (
        <button
          onClick={() => {
            const n = prompt('What does it show? (helps Claude place it)', a.note);
            if (n != null) api.patchAsset(a.id, { note: n }).then(() => qc.invalidateQueries({ queryKey: ['assets'] }));
          }}
          className="hidden text-[10px] text-ink-3 hover:text-gold group-hover:block"
          title="Describe it"
        >
          note
        </button>
      )}
      {!a.builtin && (
        <button
          onClick={() => confirm(`Delete “${a.name}” from the media? Clips already using it stop working.`) && api.deleteAsset(a.id).then(() => qc.invalidateQueries({ queryKey: ['assets'] }))}
          className="hidden text-ink-3 hover:text-rec group-hover:block"
          title="Delete"
          data-testid={`asset-del-${a.id}`}
        >
          <Trash2 size={12} />
        </button>
      )}
      <button onClick={() => add(a)} disabled={!hasLive} className="btn-dark grid h-7 w-7 shrink-0 place-items-center rounded-[6px]" title="Add at the playhead">
        <Plus size={13} />
      </button>
    </div>
  );

  return (
    <div
      data-testid="media-bin"
      className={cx('flex min-h-0 flex-1 flex-col border-t border-line', drag && 'outline-dashed outline-2 -outline-offset-2 outline-gold')}
      onDragOver={(e) => {
        if (![...e.dataTransfer.types].includes('Files')) return;
        e.preventDefault();
        setDrag(true);
      }}
      onDragLeave={() => setDrag(false)}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        setDrag(false);
        upload([...e.dataTransfer.files]);
      }}
    >
      <div className="flex items-center gap-1.5 px-2.5 pb-1.5 pt-2.5">
        <span className="flex-1 text-[11px] font-bold uppercase tracking-wide text-ink-3">Media</span>
        <button onClick={() => setVoice(!voice)} className={cx('flex h-7 items-center gap-1 rounded-[6px] px-2 text-[12px] font-semibold', voice ? 'bg-raised text-gold' : 'btn-dark')} title="Record a voice-over, or have an AI voice read a text" data-testid="voice-open">
          <Mic size={13} /> Voice
        </button>
        <button onClick={() => file.current?.click()} disabled={!!busy} data-testid="import-media" className="btn-gold flex h-7 items-center gap-1.5 rounded-[6px] px-2.5 text-[12px] font-semibold">
          <Upload size={13} /> Import
        </button>
        <input ref={file} type="file" multiple hidden data-testid="import-input" accept="video/*,audio/*,image/*,.mkv,.mov" onChange={(e) => {
          const f = [...(e.target.files ?? [])];
          e.target.value = '';
          if (f.length) upload(f);
        }} />
      </div>
      {voice && <VoicePanel project={projectId} onClose={() => setVoice(false)} onAdd={(a) => putOnTimeline(a)} />}
      <div className="flex items-center gap-1.5 px-2.5 pb-1.5">
        <div className="field flex h-7 min-w-0 flex-1 items-center gap-1.5 px-2">
          <Search size={12} className="text-ink-3" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search media" className="h-full min-w-0 flex-1 bg-transparent text-[12px] outline-none placeholder:text-ink-3" />
        </div>
        <label className="flex shrink-0 items-center gap-1 text-[10px] text-ink-3" title="Also show media imported into your other projects">
          <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} className="accent-[var(--color-gold)]" /> all
        </label>
      </div>
      {busy && <p className="mx-2.5 mb-1 rounded-[6px] bg-gold/10 px-2 py-1 text-[11px] text-gold">{busy}</p>}
      {err && <p className="mx-2.5 mb-1 rounded-[6px] border border-rec/50 bg-rec/10 px-2 py-1 text-[11px] text-rec">{err}</p>}
      <div className="min-h-0 flex-1 space-y-1 overflow-y-auto px-2 pb-2">
        {!own.length && !ready.length && !q && (
          <button onClick={() => file.current?.click()} className="w-full rounded-[8px] border-2 border-dashed border-line px-3 py-6 text-center text-[12px] text-ink-3 hover:border-gold/60 hover:text-ink-2" data-testid="bin-empty">
            <Upload size={18} className="mx-auto mb-1.5" />
            Import or drop videos, music, sounds and images here. Then drag them onto the timeline.
          </button>
        )}
        {ready.length > 0 && <div className="pt-1 text-[10px] font-bold uppercase tracking-wide text-ink-3">Takes</div>}
        {ready.flatMap((t) =>
          t.files.map((f) => (
            <div key={`${t.id}-${f.cam}`} onDoubleClick={() => addTake(f.mp4!, t.duration, `Take ${t.idx}`)} className="flex items-center gap-2 rounded-[6px] bg-panel px-1.5 py-1">
              <span className="grid h-8 w-12 place-items-center rounded-[3px] bg-panel-2 text-ink-3">
                <Film size={13} />
              </span>
              <div className="min-w-0 flex-1 text-[12px]">
                Take {t.idx} · cam {f.cam}
                <div className="text-[10px] text-ink-3">{t.duration.toFixed(1)} s</div>
              </div>
              <button onClick={() => addTake(f.mp4!, t.duration, `Take ${t.idx}`)} className="btn-dark grid h-7 w-7 place-items-center rounded-[6px]" title="Add at the playhead">
                <Plus size={13} />
              </button>
            </div>
          )),
        )}
        {own.map(row)}
        {builtins.length > 0 && <div className="pt-2 text-[10px] font-bold uppercase tracking-wide text-ink-3">Built in</div>}
        {builtins.map(row)}
      </div>
    </div>
  );
}
