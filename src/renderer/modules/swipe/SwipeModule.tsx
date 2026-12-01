import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bookmark, RefreshCw, Sparkles } from 'lucide-react';
import type { Swipe } from '@shared/types';
import { api } from '../../lib/api';
import { useUi } from '../../lib/store';
import { useJob } from '../../lib/useJob';
import { Button, Chip, cx, Empty, Select } from '../../ui';
import { NewSwipe } from './NewSwipe';
import { SwipeCard } from './SwipeCard';
import { AdaptDialog } from '../scripts/AdaptDialog';

const FOLDERS = ['Reels / Reel Kits', 'Reels / Hooks', 'Shorts / Tutorials', 'Inbox'];
const QUICK_TAGS = ['talking head', 'screen recording', 'b-roll', 'text on screen', 'music'];

export function SwipeModule() {
  const { selectedSwipeId } = useUi();
  const q = useQuery({
    queryKey: ['swipe', selectedSwipeId],
    queryFn: () => api.swipe(selectedSwipeId!),
    enabled: !!selectedSwipeId,
    refetchInterval: (query) => (['pending', 'analyzing'].includes(query.state.data?.status ?? '') ? 1500 : false),
  });
  const swipe = q.data;
  const [adapt, setAdapt] = useState(false);

  return (
    <div className="h-full space-y-3 overflow-y-auto p-3">
      <NewSwipe />
      {!selectedSwipeId && <Empty title="No swipe selected">Analyze a reel, or pick one from the Library.</Empty>}
      {swipe && <SwipeMeta swipe={swipe} />}
      {swipe?.status === 'error' && <p className="rounded-[8px] border border-rec/50 bg-rec/10 p-3 text-[12px] text-rec">{swipe.error}</p>}
      {swipe && ['pending', 'analyzing'].includes(swipe.status) && <p className="text-[12px] text-ink-3">Analyzing… this card fills in when it finishes.</p>}
      {swipe?.status === 'ready' && (
        <>
          <button onClick={() => setAdapt(true)} className="btn-gold flex h-12 w-full items-center justify-center gap-2 rounded-[8px] text-[15px]">
            <Sparkles size={16} /> Adapt to my topic
          </button>
          <SwipeCard swipe={swipe} />
          <AdaptDialog open={adapt} onOpenChange={setAdapt} swipeId={swipe.id} />
        </>
      )}
    </div>
  );
}

function SwipeMeta({ swipe }: { swipe: Swipe }) {
  const qc = useQueryClient();
  const [tag, setTag] = useState('');
  const [started, setStarted] = useState<any>(null);
  useJob(started, [['swipe', swipe.id], ['swipes']]);
  const patch = useMutation({
    mutationFn: (p: Partial<Swipe>) => api.patchSwipe(swipe.id, p),
    onSuccess: (s) => {
      qc.setQueryData(['swipe', swipe.id], s);
      qc.invalidateQueries({ queryKey: ['swipes'] });
    },
  });
  const addTag = (t: string) => {
    const v = t.trim().toLowerCase();
    if (v && !swipe.tags.includes(v)) patch.mutate({ tags: [...swipe.tags, v] });
    setTag('');
  };

  return (
    <div className="space-y-2.5">
      <div className="flex items-center gap-2">
        <span className="rounded-[5px] bg-rec px-2 py-1 text-[11px] font-bold tracking-wide text-white">SWIPE</span>
        <input
          key={swipe.id + swipe.title}
          defaultValue={swipe.title}
          onBlur={(e) => e.target.value !== swipe.title && patch.mutate({ title: e.target.value })}
          className="min-w-0 flex-1 truncate bg-transparent text-[17px] font-semibold outline-none focus:underline"
        />
        <span className="shrink-0 font-mono text-[12px] text-ink-3">kit {swipe.kit_id}</span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" className={cx(swipe.bookmarked && 'text-gold')} onClick={() => patch.mutate({ bookmarked: !swipe.bookmarked })}>
          <Bookmark size={13} fill={swipe.bookmarked ? 'currentColor' : 'none'} /> {swipe.bookmarked ? 'Saved' : 'Save For Later'}
        </Button>
        <span className="text-[12px] text-ink-3">Folder</span>
        <Select className="w-[180px]" value={swipe.folder} onChange={(e) => patch.mutate({ folder: e.target.value })}>
          {[...new Set([swipe.folder, ...FOLDERS])].map((f) => (
            <option key={f}>{f}</option>
          ))}
        </Select>
        <input
          key={swipe.id + (swipe.creator ?? '')}
          defaultValue={swipe.creator ?? ''}
          placeholder="@creator"
          onBlur={(e) => e.target.value !== (swipe.creator ?? '') && patch.mutate({ creator: e.target.value || null })}
          className="field h-9 w-[130px] px-2.5 text-[12px]"
        />
        <div className="flex-1" />
        <Button
          size="sm"
          title="Re-run cut detection and labelling"
          onClick={async () => setStarted((await api.reanalyze(swipe.id)).job)}
          disabled={swipe.status === 'analyzing'}
        >
          <RefreshCw size={13} /> Re-analyze
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {swipe.tags.map((t) => (
          <Chip key={t} onRemove={() => patch.mutate({ tags: swipe.tags.filter((x) => x !== t) })}>
            {t}
          </Chip>
        ))}
        <form
          className="flex gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            addTag(tag);
          }}
        >
          <input value={tag} onChange={(e) => setTag(e.target.value)} placeholder="Add a tag, e.g. music" className="field h-7 w-[150px] px-2 text-[12px]" />
          <Button size="sm" type="submit">
            Add
          </Button>
        </form>
        {QUICK_TAGS.filter((t) => !swipe.tags.includes(t)).map((t) => (
          <button key={t} onClick={() => addTag(t)} className="btn-dark h-7 rounded-[7px] px-2 text-[11px] text-ink-2">
            + {t}
          </button>
        ))}
      </div>
    </div>
  );
}
