import { useEffect, useState } from 'react';
import { HeyGenGenerateDialog } from '../avatar/HeyGen';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { TimelineEditor } from './TimelineEditor';
import { Plus } from 'lucide-react';
import { MediaBin, Sequences } from './ProjectPanel';
import { PlannerView, PlansList } from '../planner/Planner';
import { api } from '../../lib/api';
import { useUi } from '../../lib/store';
import { setSession, useStudio } from '../../lib/studio';
import { cx, Empty } from '../../ui';

/** Premiere-style: sequences and the project's media on the left, the open sequence on the right. */
export function TimelineModule() {
  const { projectId, selectedTimelineId, selectTimeline, selectedPlanId } = useUi();
  const qc = useQueryClient();
  const { data = [], isFetched } = useQuery({ queryKey: ['timelines', projectId], queryFn: () => api.timelines(projectId ?? undefined), enabled: !!projectId });
  const sel = data.find((t) => t.id === selectedTimelineId);
  // always have a sequence open: the last one picked, else the newest
  useEffect(() => {
    if (isFetched && !sel && data.length) useUi.setState({ selectedTimelineId: data[0].id });
  }, [isFetched, sel, data, selectTimeline]);
  const create = async () => {
    if (!projectId) return;
    const r = await api.createTimeline(projectId, 'Sequence 1');
    await qc.invalidateQueries({ queryKey: ['timelines', projectId] });
    selectTimeline(r.id);
  };

  return (
    <div className="grid h-full min-h-0 grid-cols-[minmax(220px,270px)_1fr] grid-rows-[minmax(0,1fr)]">
      <div className="flex min-h-0 flex-col border-r border-line" data-testid="project-panel">
        <Sequences />
        <PlansList />
        <MediaBin sessionId={sel?.session_id ?? null} />
      </div>
      <div className="h-full min-h-0 min-w-0 overflow-hidden">
        {selectedPlanId ? (
          <PlannerView key={selectedPlanId} planId={selectedPlanId} />
        ) : sel ? (
          <TimelineEditor key={sel.id} timelineId={sel.id} />
        ) : isFetched && !data.length ? (
          <div className="grid h-full place-items-center">
            <button onClick={create} className="btn-gold flex h-10 items-center gap-2 rounded-[8px] px-4 text-[13px] font-semibold">
              <Plus size={15} /> New sequence
            </button>
          </div>
        ) : null}
      </div>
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
