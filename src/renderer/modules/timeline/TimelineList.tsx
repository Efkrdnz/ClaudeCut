import { useMemo, useRef, useState } from 'react';
import { HeyGenGenerateDialog } from '../avatar/HeyGen';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { TimelineEditor } from './TimelineEditor';
import { FileVideo, Plus, Search, Upload } from 'lucide-react';
import { api } from '../../lib/api';
import { useUi } from '../../lib/store';
import { setSession, useStudio } from '../../lib/studio';
import { cx, Empty, Select } from '../../ui';

const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;

const VIDEO_EXT = /\.(mp4|mov|mkv|webm|m4v|avi)$/i;

/** Import a video and open a new edit of it (format picked from the video's shape). */
export function useNewFromVideo() {
  const { projectId, selectTimeline } = useUi();
  const qc = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const input = useRef<HTMLInputElement | null>(null);
  const start = async (file: File) => {
    if (!projectId) return;
    if (!VIDEO_EXT.test(file.name) && !file.type.startsWith('video/')) return setErr(`“${file.name}” isn’t a video file.`);
    setErr(null);
    setBusy(`Importing ${file.name}…`);
    try {
      const a = await api.uploadAsset(file, 'broll');
      setBusy('Setting up the edit…');
      const t = await api.timelineFromAsset(projectId, a.id);
      await qc.invalidateQueries({ queryKey: ['timelines', projectId] });
      qc.invalidateQueries({ queryKey: ['assets'] });
      selectTimeline(t.id);
    } catch (x) {
      setErr((x as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const picker = (
    <input
      ref={input}
      type="file"
      accept="video/*,.mkv,.mov"
      className="hidden"
      data-testid="new-from-video-input"
      onChange={(e) => {
        const f = e.target.files?.[0];
        e.target.value = '';
        if (f) start(f);
      }}
    />
  );
  const drop = {
    onDragOver: (e: React.DragEvent) => {
      if ([...e.dataTransfer.items].some((i) => i.kind === 'file')) e.preventDefault();
    },
    onDrop: (e: React.DragEvent) => {
      const f = [...e.dataTransfer.files].find((x) => VIDEO_EXT.test(x.name) || x.type.startsWith('video/'));
      if (!f) return;
      e.preventDefault();
      start(f);
    },
  };
  return { pick: () => input.current?.click(), start, busy, err, picker, drop };
}

/** Big empty-state target: pick or drop a video to start editing. */
function NewFromVideo({ nv }: { nv: ReturnType<typeof useNewFromVideo> }) {
  return (
    <div className="grid h-full place-items-center p-6" {...nv.drop}>
      <button
        onClick={nv.pick}
        disabled={!!nv.busy}
        className="flex w-full max-w-[520px] flex-col items-center gap-3 rounded-[14px] border-2 border-dashed border-gold/50 bg-gold/5 px-8 py-12 text-center hover:border-gold hover:bg-gold/10"
      >
        <span className="grid h-14 w-14 place-items-center rounded-full btn-gold">
          <FileVideo size={26} />
        </span>
        <span className="text-[17px] font-bold text-ink">{nv.busy ?? 'New edit from video'}</span>
        <span className="text-[13px] text-ink-2">Pick a video or drop it here. ARK sets the format from its shape and puts it on the timeline, picture and sound linked.</span>
        <span className="text-[12px] text-ink-3">Then type what you want: “remove the silences and the ums”, “add captions”, “every time I say ‘let’s go’ add a 🔥”…</span>
      </button>
      {nv.err && <p className="mt-3 rounded-[6px] border border-rec/50 bg-rec/10 px-2 py-1 text-[12px] text-rec">{nv.err}</p>}
    </div>
  );
}

/** Timelines list + the editor for the picked one. */
export function TimelineModule() {
  const { projectId, selectedTimelineId, selectTimeline } = useUi();
  const qc = useQueryClient();
  const nv = useNewFromVideo();
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<'newest' | 'oldest' | 'name'>('newest');
  const { data = [] } = useQuery({ queryKey: ['timelines', projectId], queryFn: () => api.timelines(projectId ?? undefined), enabled: !!projectId });
  const list = useMemo(() => {
    const f = data.filter((t) => t.name.toLowerCase().includes(q.toLowerCase()));
    if (sort === 'oldest') f.reverse();
    if (sort === 'name') f.sort((a, b) => a.name.localeCompare(b.name));
    return f;
  }, [data, q, sort]);
  const sel = data.find((t) => t.id === selectedTimelineId);

  return (
    <div className="grid h-full min-h-0 grid-cols-[minmax(180px,230px)_1fr] grid-rows-[minmax(0,1fr)]">
      {nv.picker}
      <div className="flex min-h-0 flex-col border-r border-line" {...nv.drop}>
        <div className="px-2.5 pt-2.5">
          <button onClick={nv.pick} disabled={!!nv.busy} className="btn-gold flex h-9 w-full items-center justify-center gap-2 rounded-[8px] text-[13px] font-semibold" title="Import a video and start a new edit (or drop a video on this list)">
            <Upload size={15} /> {nv.busy ?? 'New edit from video'}
          </button>
          {nv.err && <p className="mt-1.5 rounded-[6px] border border-rec/50 bg-rec/10 px-2 py-1 text-[11px] text-rec">{nv.err}</p>}
        </div>
        <div className="flex gap-1.5 p-2.5">
          <div className="field flex h-9 min-w-0 flex-1 items-center gap-2 px-2.5">
            <Search size={14} className="text-ink-3" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search timelines" className="h-full min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-ink-3" />
          </div>
          <Select className="w-[96px]" value={sort} onChange={(e) => setSort(e.target.value as typeof sort)}>
            <option value="newest">Newest</option>
            <option value="oldest">Oldest</option>
            <option value="name">Name</option>
          </Select>
          <button
            title="New empty timeline"
            onClick={async () => {
              if (!projectId) return;
              const name = prompt('Timeline name', 'New edit');
              if (!name?.trim()) return;
              const r = await api.createTimeline(projectId, name.trim());
              await qc.invalidateQueries({ queryKey: ['timelines', projectId] });
              selectTimeline(r.id);
            }}
            className="btn-dark grid h-9 w-9 shrink-0 place-items-center rounded-[8px]"
          >
            <Plus size={17} />
          </button>
        </div>
        <div className="min-h-0 flex-1 space-y-1 overflow-y-auto px-2 pb-2">
          {list.length === 0 && <Empty title="No edits yet">Drop a video here, or press “New edit from video”.</Empty>}
          {list.map((t) => (
            <button
              key={t.id}
              onClick={() => selectTimeline(t.id)}
              className={cx(
                'w-full rounded-[8px] border px-2.5 py-2 text-left',
                t.id === selectedTimelineId ? 'gold-outline border-gold bg-raised' : 'border-transparent bg-panel-2 hover:bg-raised',
              )}
            >
              <div className={cx('truncate text-[13px] font-semibold', t.id === selectedTimelineId && 'text-gold')}>{t.name}</div>
              <div className="mt-0.5 flex items-center gap-2 font-mono text-[11px] text-ink-3">
                {t.created_at.slice(5, 10).replace('-', '/')} <span className="text-ink-2">{fmt(t.duration)}</span>
                {t.rec && <span className="rounded-[3px] bg-rec px-1 font-sans text-[10px] font-bold text-white">REC</span>}
              </div>
            </button>
          ))}
        </div>
      </div>
      <div className="h-full min-h-0 min-w-0 overflow-hidden">{sel ? <TimelineEditor key={sel.id} timelineId={sel.id} /> : <NewFromVideo nv={nv} />}</div>
    </div>
  );
}

export function FilmQueue() {
  const qc = useQueryClient();
  const { data = [] } = useQuery({ queryKey: ['sessions'], queryFn: api.sessions, refetchInterval: 5000 });
  const { openModule, brandId, selectTimeline } = useUi();
  const active = useStudio((s) => s.sessionId);
  const [gen, setGen] = useState<{ id: string; name: string } | null>(null);
  const setMode = async (id: string, mode: 'film' | 'heygen') => {
    await api.setSessionMode(id, mode);
    qc.invalidateQueries({ queryKey: ['sessions'] });
  };
  return (
    <div className="h-full space-y-1 overflow-y-auto p-2.5">
      {data.length === 0 && <Empty title="Film Queue is empty">Press “Film This Reel” on a script to queue it.</Empty>}
      {data.map((s) => (
        <div key={s.id} className={cx('space-y-1.5 rounded-[8px] border px-2.5 py-2', s.id === active ? 'gold-outline border-gold bg-raised' : 'border-transparent bg-panel-2')}>
          <div className="flex items-center gap-2">
            <span className={cx('h-2 w-2 rounded-full', s.status === 'to_film' ? 'bg-gold' : 'bg-payoff')} />
            <div className="min-w-0 flex-1">
              <div className="truncate text-[13px] font-semibold">{s.name}</div>
              <div className="text-[11px] text-ink-3">
                {s.status === 'to_film' ? 'to film' : s.status} · {s.takes ?? 0} take{s.takes === 1 ? '' : 's'}
              </div>
            </div>
            {s.mode === 'heygen' ? (
              <button onClick={() => setGen({ id: s.id, name: s.name })} className="btn-gold h-8 rounded-[7px] px-3 text-[12px]">
                Generate
              </button>
            ) : (
              <button
                onClick={() => {
                  setSession(s.id);
                  openModule('studio', { besides: useUi.getState().focusedPane });
                }}
                className="btn-gold h-8 rounded-[7px] px-3 text-[12px]"
              >
                Film
              </button>
            )}
          </div>
          <div className="flex items-center gap-1">
            {(
              [
                ['film', 'Film myself'],
                ['heygen', 'Generate with HeyGen'],
              ] as const
            ).map(([m, label]) => (
              <button
                key={m}
                onClick={() => setMode(s.id, m)}
                className={cx('h-6 rounded-[6px] px-2 text-[11px]', s.mode === m ? 'bg-raised font-semibold text-gold ring-1 ring-gold/50' : 'text-ink-3 hover:text-ink')}
              >
                {label}
              </button>
            ))}
            <div className="flex-1" />
            {s.timeline_id && (
              <button
                onClick={() => {
                  selectTimeline(s.timeline_id!);
                  openModule('timeline', { besides: useUi.getState().focusedPane });
                }}
                className="text-[11px] text-ink-3 hover:text-gold"
              >
                Timeline →
              </button>
            )}
          </div>
          {s.mode === 'heygen' && <HeyGenTakeStatus sessionId={s.id} />}
        </div>
      ))}
      {gen && <HeyGenGenerateDialog open={!!gen} onOpenChange={(o) => !o && setGen(null)} sessionId={gen.id} sessionName={gen.name} brandId={brandId} />}
    </div>
  );
}

function HeyGenTakeStatus({ sessionId }: { sessionId: string }) {
  const { data = [] } = useQuery({
    queryKey: ['takes', sessionId],
    queryFn: () => api.takes(sessionId),
    refetchInterval: (q) => (q.state.data?.some((t) => t.status === 'generating' || t.status === 'processing') ? 3000 : false),
  });
  const hg = data.filter((t) => t.files[0]?.label.startsWith('HeyGen'));
  const last = hg[0];
  if (!last) return null;
  const text =
    last.status === 'generating'
      ? 'HeyGen is rendering… (you can keep working; it’s picked up even after a restart)'
      : last.status === 'processing'
        ? 'Downloaded, preparing the take…'
        : last.status === 'ready'
          ? `Ready: take ${last.idx}, ${last.duration.toFixed(1)} s. Open the timeline and press AutoCut.`
          : `Failed: ${last.error}`;
  return <div className={cx('rounded-[6px] px-2 py-1 text-[11px]', last.status === 'error' ? 'bg-rec/10 text-rec' : last.status === 'ready' ? 'bg-payoff/10 text-payoff' : 'bg-gold/10 text-gold')}>{text}</div>;
}
