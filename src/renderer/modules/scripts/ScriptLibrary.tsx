import { useState } from 'react';
import * as DM from '@radix-ui/react-dropdown-menu';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bookmark, FileText, Filter, MoreHorizontal, Plus, Search } from 'lucide-react';
import type { Script } from '@shared/types';
import { readTime, spokenWords } from '@shared/script';
import { api } from '../../lib/api';
import { useUi } from '../../lib/store';
import { cx, Empty } from '../../ui';

/** Script library (ref 06): search, saved filter, +, rows with thumb, rank, title (kit), stats. */
export function ScriptLibrary() {
  const { brandId, selectedScriptId, selectScript, openModule } = useUi();
  const qc = useQueryClient();
  const [q, setQ] = useState('');
  const [onlySaved, setOnlySaved] = useState(false);
  const { data = [], isLoading } = useQuery({ queryKey: ['scripts', brandId, q], queryFn: () => api.scripts(brandId, q) });
  const list = onlySaved ? data.filter((s) => s.saved_for_later) : data;

  const open = (id: string) => {
    selectScript(id);
    openModule('script', { besides: useUi.getState().focusedPane });
  };
  const create = useMutation({
    mutationFn: () => api.createScript({ title: 'Untitled script', brand_id: brandId }),
    onSuccess: (s) => {
      qc.invalidateQueries({ queryKey: ['scripts'] });
      open(s.id);
    },
  });

  return (
    <div className="flex h-full flex-col">
      <div className="flex gap-1.5 p-2.5">
        <div className="field flex h-9 flex-1 items-center gap-2 px-2.5">
          <Search size={14} className="text-ink-3" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Title or @creator" className="h-full flex-1 bg-transparent text-[13px] outline-none placeholder:text-ink-3" />
        </div>
        <button
          onClick={() => setOnlySaved(!onlySaved)}
          title={onlySaved ? 'Showing saved for later' : 'Show saved for later only'}
          className={cx('btn-dark relative grid h-9 w-9 place-items-center rounded-[8px]', onlySaved && 'text-gold')}
        >
          <Filter size={15} />
          {onlySaved && <span className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-gold" />}
        </button>
        <button onClick={() => create.mutate()} title="New script" className="btn-gold grid h-9 w-9 place-items-center rounded-[8px]">
          <Plus size={17} />
        </button>
      </div>
      <div className="min-h-0 flex-1 space-y-1 overflow-y-auto px-2 pb-2">
        {!isLoading && list.length === 0 && (
          <Empty title="No scripts yet">Open a swipe and press “Adapt to my topic”, or start a blank script with +.</Empty>
        )}
        {list.map((s, i) => (
          <Row key={s.id} s={s} rank={i + 1} selected={s.id === selectedScriptId} onClick={() => open(s.id)} />
        ))}
      </div>
    </div>
  );
}

function Row({ s, rank, selected, onClick }: { s: Script; rank: number; selected: boolean; onClick(): void }) {
  const qc = useQueryClient();
  const { selectScript, selectedScriptId } = useUi();
  const refresh = () => qc.invalidateQueries({ queryKey: ['scripts'] });
  const save = useMutation({ mutationFn: () => api.patchScript(s.id, { saved_for_later: !s.saved_for_later }), onSuccess: refresh });
  const dup = useMutation({ mutationFn: () => api.duplicateScript(s.id), onSuccess: refresh });
  const del = useMutation({
    mutationFn: () => api.deleteScript(s.id),
    onSuccess: () => {
      if (selectedScriptId === s.id) selectScript(null);
      refresh();
    },
  });
  const words = spokenWords(s.body);
  const item = 'cursor-pointer rounded-[6px] px-2.5 py-1.5 text-[13px] outline-none data-[highlighted]:bg-raised';
  return (
    <div
      onClick={onClick}
      className={cx(
        'group flex cursor-pointer items-center gap-2.5 rounded-[8px] border p-1.5 pr-2',
        selected ? 'gold-outline border-gold bg-raised' : 'border-transparent bg-panel-2 hover:bg-raised',
      )}
    >
      {s.swipe_thumb ? (
        <img src={s.swipe_thumb} alt="" className="h-[52px] w-[38px] shrink-0 rounded-[5px] object-cover" />
      ) : (
        <div className="grid h-[52px] w-[38px] shrink-0 place-items-center rounded-[5px] bg-raised text-ink-3">
          <FileText size={15} />
        </div>
      )}
      <div className="min-w-0 flex-1">
        <div className="line-clamp-2 text-[13px] font-semibold leading-tight">
          {s.title} <span className="font-normal text-ink-2">(kit {s.kit_id})</span>
        </div>
        <div className="mt-1 flex items-center gap-1.5 truncate text-[11px] text-ink-3">
          <span className="font-mono text-ink-2">{rank}</span>
          <span className="font-semibold text-gold">{words}w</span>
          <span>· {readTime(words, s.wpm)}</span>
          {s.shot_list && <span>· {s.shot_list.length} shots</span>}
          {s.swipe_creator && <span className="truncate">· from {s.swipe_creator}</span>}
        </div>
      </div>
      <button
        onClick={(e) => {
          e.stopPropagation();
          save.mutate();
        }}
        className={cx('p-1', s.saved_for_later ? 'text-gold' : 'text-ink-3 hover:text-ink')}
        title="Save for later"
      >
        <Bookmark size={15} fill={s.saved_for_later ? 'currentColor' : 'none'} />
      </button>
      <DM.Root>
        <DM.Trigger onClick={(e) => e.stopPropagation()} className="p-1 text-ink-3 outline-none hover:text-ink">
          <MoreHorizontal size={16} />
        </DM.Trigger>
        <DM.Portal>
          <DM.Content align="end" className="z-50 min-w-[160px] rounded-[8px] border border-line bg-panel p-1 shadow-xl" onClick={(e) => e.stopPropagation()}>
            <DM.Item className={item} onSelect={() => dup.mutate()}>
              Duplicate
            </DM.Item>
            <DM.Item className={cx(item, 'text-rec')} onSelect={() => confirm(`Delete “${s.title}”?`) && del.mutate()}>
              Delete
            </DM.Item>
          </DM.Content>
        </DM.Portal>
      </DM.Root>
    </div>
  );
}
