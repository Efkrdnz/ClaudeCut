import { useState } from 'react';
import * as DM from '@radix-ui/react-dropdown-menu';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bookmark, Filter, MoreHorizontal, Plus, Search } from 'lucide-react';
import type { Swipe } from '@shared/types';
import { api } from '../../lib/api';
import { fmtCount, useUi } from '../../lib/store';
import { cx, Empty } from '../../ui';

/** Swipe library list, styled like ref 06. */
export function SwipeLibrary() {
  const { brandId, selectedSwipeId, selectSwipe, openModule } = useUi();
  const [q, setQ] = useState('');
  const [onlySaved, setOnlySaved] = useState(false);
  const { data = [], isLoading } = useQuery({
    queryKey: ['swipes', brandId, q],
    queryFn: () => api.swipes(brandId, q),
    refetchInterval: (query) => (query.state.data?.some((s) => s.status === 'analyzing' || s.status === 'pending') ? 2000 : false),
  });
  const list = onlySaved ? data.filter((s) => s.bookmarked) : data;

  return (
    <div className="flex h-full flex-col">
      <div className="flex gap-1.5 p-2.5">
        <div className="field flex h-9 flex-1 items-center gap-2 px-2.5">
          <Search size={14} className="text-ink-3" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Title or @creator" className="h-full flex-1 bg-transparent text-[13px] outline-none placeholder:text-ink-3" />
        </div>
        <button
          onClick={() => setOnlySaved(!onlySaved)}
          title={onlySaved ? 'Showing saved only' : 'Show saved only'}
          className={cx('btn-dark relative grid h-9 w-9 place-items-center rounded-[8px]', onlySaved && 'text-gold')}
        >
          <Filter size={15} />
          {onlySaved && <span className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-gold" />}
        </button>
        <button
          onClick={() => {
            selectSwipe(null);
            openModule('swipe');
          }}
          title="New swipe"
          className="btn-gold grid h-9 w-9 place-items-center rounded-[8px]"
        >
          <Plus size={17} />
        </button>
      </div>
      <div className="min-h-0 flex-1 space-y-1 overflow-y-auto px-2 pb-2">
        {!isLoading && list.length === 0 && <Empty title="No swipes yet">Paste a reel URL in Viral Studio or drop a video file.</Empty>}
        {list.map((s, i) => (
          <Row
            key={s.id}
            s={s}
            rank={i + 1}
            selected={s.id === selectedSwipeId}
            onClick={() => {
              selectSwipe(s.id);
              openModule('swipe', { besides: useUi.getState().focusedPane });
            }}
          />
        ))}
      </div>
    </div>
  );
}

function Row({ s, rank, selected, onClick }: { s: Swipe; rank: number; selected: boolean; onClick(): void }) {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: ['swipes'] });
  const bookmark = useMutation({ mutationFn: () => api.patchSwipe(s.id, { bookmarked: !s.bookmarked }), onSuccess: refresh });
  const del = useMutation({ mutationFn: () => api.deleteSwipe(s.id), onSuccess: refresh });
  const st = s.stats;
  return (
    <div
      onClick={onClick}
      className={cx(
        'group flex cursor-pointer items-center gap-2.5 rounded-[8px] border p-1.5 pr-2',
        selected ? 'gold-outline border-gold bg-raised' : 'border-transparent bg-panel-2 hover:bg-raised',
      )}
    >
      {s.thumb ? (
        <img src={s.thumb} alt="" className="h-[52px] w-[38px] shrink-0 rounded-[5px] object-cover" />
      ) : (
        <div className="h-[52px] w-[38px] shrink-0 rounded-[5px] bg-black" />
      )}
      <div className="min-w-0 flex-1">
        <div className="line-clamp-2 text-[13px] font-semibold leading-tight">
          {s.title} <span className="font-normal text-ink-2">(kit {s.kit_id})</span>
        </div>
        <div className="mt-1 flex items-center gap-1.5 truncate text-[11px] text-ink-3">
          <span className="font-mono text-ink-2">{rank}</span>
          {s.status === 'ready' && st ? (
            <>
              <span className="font-semibold text-gold">{st.shots} shots</span>
              <span>· {st.cutsPerMin.toFixed(0)} cpm</span>
              {s.meta.likes != null && <span>· {fmtCount(s.meta.likes)} l</span>}
              {s.meta.views != null && <span>· {fmtCount(s.meta.views)} v</span>}
              {s.creator && <span className="truncate">· {s.creator}</span>}
            </>
          ) : (
            <span className={s.status === 'error' ? 'text-rec' : 'text-gold'}>{s.status === 'error' ? 'failed' : 'analyzing…'}</span>
          )}
        </div>
      </div>
      <button
        onClick={(e) => {
          e.stopPropagation();
          bookmark.mutate();
        }}
        className={cx('p-1', s.bookmarked ? 'text-gold' : 'text-ink-3 hover:text-ink')}
        title="Save for later"
      >
        <Bookmark size={15} fill={s.bookmarked ? 'currentColor' : 'none'} />
      </button>
      <DM.Root>
        <DM.Trigger onClick={(e) => e.stopPropagation()} className="p-1 text-ink-3 outline-none hover:text-ink">
          <MoreHorizontal size={16} />
        </DM.Trigger>
        <DM.Portal>
          <DM.Content align="end" className="z-50 min-w-[160px] rounded-[8px] border border-line bg-panel p-1 shadow-xl" onClick={(e) => e.stopPropagation()}>
            <DM.Item className="cursor-pointer rounded-[6px] px-2.5 py-1.5 text-[13px] outline-none data-[highlighted]:bg-raised" onSelect={() => api.reanalyze(s.id).then(refresh)}>
              Re-analyze
            </DM.Item>
            {s.url && (
              <DM.Item className="cursor-pointer rounded-[6px] px-2.5 py-1.5 text-[13px] outline-none data-[highlighted]:bg-raised" onSelect={() => window.open(s.url!, '_blank')}>
                Open Original
              </DM.Item>
            )}
            <DM.Item
              className="cursor-pointer rounded-[6px] px-2.5 py-1.5 text-[13px] text-rec outline-none data-[highlighted]:bg-raised"
              onSelect={() => confirm(`Delete “${s.title}” and its cached video?`) && del.mutate()}
            >
              Delete
            </DM.Item>
          </DM.Content>
        </DM.Portal>
      </DM.Root>
    </div>
  );
}
