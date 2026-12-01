import { useEffect, useState } from 'react';
import * as D from '@radix-ui/react-dialog';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Sparkles } from 'lucide-react';
import type { Job } from '@shared/types';
import { formatStatsLine } from '@shared/stats';
import { api } from '../../lib/api';
import { useUi } from '../../lib/store';
import { useJob } from '../../lib/useJob';
import { Button, Select } from '../../ui';

/**
 * "Adapt to my topic": pick a swipe + topic + brand → Claude writes a new script that keeps the
 * swipe's exact shot structure and pacing, in the brand's voice.
 */
export function AdaptDialog({
  open,
  onOpenChange,
  swipeId,
  scriptId,
  defaultTopic,
}: {
  open: boolean;
  onOpenChange(o: boolean): void;
  swipeId?: string | null;
  scriptId?: string | null; // rewrite this script instead of creating a new one
  defaultTopic?: string | null;
}) {
  const { brandId, selectScript, openModule } = useUi();
  const qc = useQueryClient();
  const swipes = useQuery({ queryKey: ['swipes', null, ''], queryFn: () => api.swipes(null, ''), enabled: open });
  const brands = useQuery({ queryKey: ['brands'], queryFn: api.brands, enabled: open });
  const ready = (swipes.data ?? []).filter((s) => s.status === 'ready' && s.shots.length);

  const [sw, setSw] = useState('');
  const [topic, setTopic] = useState('');
  const [brand, setBrand] = useState<string>('');
  const [notes, setNotes] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [started, setStarted] = useState<Job | null>(null);
  const job = useJob(started, [['scripts'], ['usage'], ['hooks']]);

  useEffect(() => {
    if (!open) return;
    setSw(swipeId ?? '');
    setTopic(defaultTopic ?? '');
    setBrand(brandId ?? '');
    setErr(null);
    setStarted(null);
  }, [open, swipeId, defaultTopic, brandId]);

  useEffect(() => {
    if (!sw && ready.length) setSw(ready[0].id);
  }, [ready, sw]);

  useEffect(() => {
    if (job?.status === 'done') {
      const id = (job.result as { script_id: string }).script_id;
      qc.invalidateQueries({ queryKey: ['script', id] });
      selectScript(id);
      openModule('script');
      onOpenChange(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job?.status]);

  const swipe = ready.find((s) => s.id === sw);
  const running = job?.status === 'running';

  const start = async () => {
    setErr(null);
    try {
      const r = await api.adapt({ swipe_id: sw, topic, brand_id: brand || null, notes: notes || undefined, script_id: scriptId ?? null });
      setStarted(r.job);
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  return (
    <D.Root open={open} onOpenChange={(o) => !running && onOpenChange(o)}>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-50 bg-black/60" />
        <D.Content className="fixed left-1/2 top-1/2 z-50 w-[560px] max-w-[94vw] -translate-x-1/2 -translate-y-1/2 rounded-[12px] border border-line bg-panel p-5 shadow-2xl">
          <D.Title className="flex items-center gap-2 text-[16px] font-semibold">
            <Sparkles size={16} className="text-gold" /> Adapt to my topic
          </D.Title>
          <D.Description className="mt-1 text-[12px] text-ink-3">
            Claude keeps the swipe’s shot count, timing, hook/setup/payoff/CTA split and b-roll and screen-recording slots, and writes new words in your brand’s voice.
            {scriptId && ' This replaces the current script’s body.'}
          </D.Description>

          <div className="mt-4 space-y-3">
            <label className="block space-y-1">
              <span className="text-[11px] font-medium text-ink-3">Format (swipe reference)</span>
              <Select value={sw} onChange={(e) => setSw(e.target.value)} disabled={running}>
                {ready.length === 0 && <option value="">No analyzed swipes yet</option>}
                {ready.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.title} (kit {s.kit_id}) · {s.shots.length} shots
                  </option>
                ))}
              </Select>
              {swipe?.stats && <span className="block text-[11px] text-ink-3">{formatStatsLine(swipe.stats)}</span>}
            </label>
            <label className="block space-y-1">
              <span className="text-[11px] font-medium text-ink-3">Your topic</span>
              <textarea
                value={topic}
                onChange={(e) => setTopic(e.target.value)}
                rows={2}
                disabled={running}
                placeholder="e.g. How I batch-film a week of reels in one afternoon"
                className="field w-full resize-none p-2.5 text-[13px]"
                autoFocus
              />
            </label>
            <div className="grid grid-cols-2 gap-2.5">
              <label className="block space-y-1">
                <span className="text-[11px] font-medium text-ink-3">Brand voice</span>
                <Select value={brand} onChange={(e) => setBrand(e.target.value)} disabled={running}>
                  <option value="">No brand</option>
                  {(brands.data ?? []).map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </Select>
              </label>
              <label className="block space-y-1">
                <span className="text-[11px] font-medium text-ink-3">Extra direction (optional)</span>
                <input
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  disabled={running}
                  placeholder="e.g. mention my free template"
                  className="field h-9 w-full px-2.5 text-[13px]"
                />
              </label>
            </div>
          </div>

          {job && job.status !== 'done' && (
            <div className="mt-4">
              <div className="flex justify-between text-[12px]">
                <span className={job.status === 'error' ? 'text-rec' : 'text-ink-2'}>{job.status === 'error' ? job.error : `${job.step}…`}</span>
                {running && <span className="text-ink-3">usually 30–90 s</span>}
              </div>
              {running && (
                <div className="mt-1 h-1 overflow-hidden rounded-full bg-raised">
                  <div className="h-full animate-pulse bg-gold transition-[width]" style={{ width: `${Math.max(job.progress, 0.15) * 100}%` }} />
                </div>
              )}
            </div>
          )}
          {err && <p className="mt-3 text-[12px] text-rec">{err}</p>}

          <div className="mt-5 flex justify-end gap-2">
            <D.Close asChild>
              <Button disabled={running}>Cancel</Button>
            </D.Close>
            <Button variant="gold" disabled={running || !sw || topic.trim().length < 3} onClick={start}>
              <Sparkles size={14} /> {running ? 'Writing…' : scriptId ? 'Rewrite script' : 'Write script'}
            </Button>
          </div>
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}
