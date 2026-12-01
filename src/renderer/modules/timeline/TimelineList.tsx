import { useMemo, useState } from 'react';
import { HeyGenGenerateDialog } from '../avatar/HeyGen';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { TimelineEditor } from './TimelineEditor';
import { Plus, Search } from 'lucide-react';
import { api } from '../../lib/api';
import { useUi } from '../../lib/store';
import { setSession, useStudio } from '../../lib/studio';
import { cx, Empty, Select } from '../../ui';

const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;

/** Timelines list (ref 03). The lane editor itself arrives in Slice 5. */
export function TimelineModule() {
  const { projectId, selectedTimelineId, selectTimeline } = useUi();
  const qc = useQueryClient();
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
    <div className="grid h-full grid-cols-[minmax(180px,230px)_1fr]">
      <div className="flex min-h-0 flex-col border-r border-line">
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
            className="btn-gold grid h-9 w-9 shrink-0 place-items-center rounded-[8px]"
          >
            <Plus size={17} />
          </button>
        </div>
        <div className="min-h-0 flex-1 space-y-1 overflow-y-auto px-2 pb-2">
          {list.length === 0 && <Empty title="No timelines">Press “Film This Reel” on a script.</Empty>}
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
      <div className="min-w-0">{sel ? <TimelineEditor key={sel.id} timelineId={sel.id} /> : <Empty title="Timeline">Pick a timeline.</Empty>}</div>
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
