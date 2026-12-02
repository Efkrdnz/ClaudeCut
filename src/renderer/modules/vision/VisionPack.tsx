import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Cpu, Eye, FolderOpen, HardDrive, Loader2, Trash2 } from 'lucide-react';
import type { Job } from '@shared/types';
import { api } from '../../lib/api';
import { useJob } from '../../lib/useJob';
import { Button, cx } from '../../ui';

export const fmtBytes = (b: number) => (b >= 1e9 ? `${(b / 1e9).toFixed(2)} GB` : b >= 1e6 ? `${Math.round(b / 1e6)} MB` : b > 0 ? `${Math.max(1, Math.round(b / 1e3))} KB` : '0 MB');

/** A progress bar for a running job: step text, percent, bar. */
export function JobProgress({ job }: { job: Job }) {
  const pct = Math.round((job.progress ?? 0) * 100);
  return (
    <div className="mt-2 space-y-1" data-testid="job-progress">
      <div className="flex items-center gap-2 text-[12px] text-gold">
        <Loader2 size={13} className="animate-spin" />
        <span className="flex-1 truncate">{job.step}</span>
        <span className="font-mono">{pct}%</span>
      </div>
      <div className="h-2 overflow-hidden rounded-full bg-raised">
        <div className="h-full rounded-full bg-gold transition-[width] duration-500" style={{ width: `${Math.max(2, pct)}%` }} />
      </div>
    </div>
  );
}

/** Settings card: what ARK can see (Gemini) and follow (vision pack): status, size, install with progress, remove. */
export function VisionPackCard() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['vision'], queryFn: () => api.vision() });
  const [started, setStarted] = useState<Job | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const job = useJob(started, [['vision'], ['storage']]);
  const v = q.data;
  const running = job?.status === 'running';
  useEffect(() => {
    if (job?.status === 'done') {
      const r = job.result as { bytes?: number; warning?: string };
      setMsg(`Installed${r?.bytes ? ` · ${fmtBytes(r.bytes)} on disk` : ''}.${r?.warning ? ` ${r.warning}` : ''}`);
      api.vision(true).then(() => qc.invalidateQueries({ queryKey: ['vision'] }));
    }
  }, [job?.status]); // eslint-disable-line react-hooks/exhaustive-deps
  const install = async (tier: 'lite' | 'full') => {
    if (tier === 'full' && !(unfinished && parts?.torch) && !confirm('Install the GPU vision pack?\n\nIt downloads about 3 GB (PyTorch with CUDA + SAM 2) and takes about 4–5 GB on disk. It needs an NVIDIA GPU. You can remove it again here.')) return;
    setMsg(null);
    setStarted((await api.installVision(tier)).job);
  };
  const remove = async () => {
    if (!confirm(`Remove the vision pack and free ${fmtBytes(v?.bytes ?? 0)}? You can install it again later.`)) return;
    const r = await api.removeVision();
    setMsg(`Removed · freed ${fmtBytes(r.freed)}.`);
    qc.invalidateQueries({ queryKey: ['vision'] });
    qc.invalidateQueries({ queryKey: ['storage'] });
  };
  const p = v?.pack;
  const parts = v?.parts;
  const installed = !!p && p.installed !== 'none';
  // files on disk but the install never got to the end (e.g. it failed or was closed half-way)
  const unfinished = !!parts && !parts.finished && (v?.bytes ?? 0) > 20e6;
  return (
    <div className="rounded-[8px] border border-line bg-panel-2 p-3 text-[12px]" data-testid="vision-card">
      <div className="flex items-center gap-2">
        <span className="grid h-7 w-7 place-items-center rounded-[6px] bg-setup/80 text-black">
          <Eye size={15} />
        </span>
        <div className="flex-1">
          <div className="text-[13px] font-semibold text-ink">AI vision</div>
          <div className="text-[11px] text-ink-3">What ARK can see in your footage, and how precisely it follows things</div>
        </div>
      </div>
      <div className="mt-2 grid grid-cols-2 gap-2">
        <div className={cx('rounded-[6px] px-2 py-1.5', v?.gemini ? 'bg-payoff/10 text-payoff' : 'bg-raised text-ink-3')}>
          <b>Find moments &amp; objects</b>
          <div>{v?.gemini ? 'Gemini: on' : 'needs GEMINI_API_KEY'}</div>
        </div>
        <div className={cx('rounded-[6px] px-2 py-1.5', p?.backend ? 'bg-payoff/10 text-payoff' : 'bg-raised text-ink-3')} data-testid="pack-status">
          <b>Follow + outline (vision pack)</b>
          <div className="flex items-center gap-1">
            {p?.backend && <CheckCircle2 size={12} />}
            {p?.backend === 'sam2'
              ? `Installed: GPU (SAM 2 on ${p.device})`
              : p?.backend === 'opencv'
                ? `Installed: Lite (CPU)${p.installed === 'full' ? ' · GPU part not working' : unfinished ? ' · GPU part not finished' : ''}`
                : installed
                  ? 'Installed, but not working'
                  : unfinished
                    ? 'Not finished installing'
                    : 'Not installed'}
          </div>
          {(installed || unfinished) && (
            <div className="mt-0.5 flex items-center gap-1 text-[11px] text-ink-2">
              <HardDrive size={11} /> {fmtBytes(v?.bytes ?? 0)} on disk
            </div>
          )}
        </div>
      </div>
      {p?.errors?.length && installed && (p.installed === 'full' || !p.backend) ? <p className="mt-1.5 text-[11px] text-ink-3">{p.errors.join(' · ')}</p> : null}
      {unfinished && parts && (
        <div className="mt-1.5 rounded-[6px] bg-gold/10 px-2 py-1.5 text-[11px] text-gold" data-testid="pack-unfinished">
          {p?.backend
            ? `An earlier GPU-pack install stopped before the end (Lite works meanwhile). Already there:`
            : `An earlier install stopped before the end, so ${fmtBytes(v?.bytes ?? 0)} is downloaded but the pack isn’t ready. Already there:`}{' '}
          {(
            [
              ['Python', parts.python],
              ['OpenCV', parts.opencv],
              ['PyTorch', parts.torch],
              ['SAM 2', parts.sam2],
              ['SAM 2 model', parts.model],
            ] as const
          )
            .map(([n, ok]) => `${n} ${ok ? '✓' : '✗'}`)
            .join(' · ')}
          . Press <b>{parts.torch ? 'Finish GPU pack install' : 'Install'}</b> to finish: it reuses what’s downloaded{parts.torch ? ' (PyTorch isn’t downloaded again)' : ''}. Or Remove to free the space.
        </div>
      )}
      {v && (
        <p className={cx('mt-1.5 flex items-center gap-1 text-[11px]', v.free != null && v.free < 7e9 ? 'text-rec' : 'text-ink-3')} data-testid="pack-target">
          <HardDrive size={11} /> Installs to <span className="font-mono">{v.dir}</span>
          {v.free != null && ` · ${fmtBytes(v.free)} free on ${v.drive}`}
          {v.free != null && v.free < 7e9 && ' (the GPU pack needs about 7 GB while installing)'}
        </p>
      )}
      {running && job ? <JobProgress job={job} /> : null}
      {job?.status === 'error' && <p className="mt-1.5 whitespace-pre-line rounded-[6px] bg-rec/10 px-2 py-1 text-rec">{job.error}</p>}
      {msg && !running && <p className="mt-1.5 rounded-[6px] bg-payoff/10 px-2 py-1 text-payoff">{msg}</p>}
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <Button size="sm" disabled={running || p?.backend === 'sam2'} onClick={() => install('lite')} title={p?.backend === 'sam2' ? 'The GPU pack already includes Lite' : undefined}>
          <Cpu size={12} /> {p?.backend === 'sam2' ? 'Lite included' : p?.installed === 'lite' ? 'Reinstall Lite' : 'Install Lite (CPU, ~250 MB)'}
        </Button>
        <Button size="sm" variant="gold" disabled={running} onClick={() => install('full')}>
          {p?.installed === 'full' ? 'Reinstall GPU pack' : unfinished && parts?.torch ? 'Finish GPU pack install' : 'Install GPU pack (NVIDIA, ~3 GB download)'}
        </Button>
        {(installed || unfinished) && (
          <Button size="sm" variant="ghost" className="text-rec" disabled={running} onClick={remove}>
            <Trash2 size={12} /> Remove
          </Button>
        )}
        <button onClick={() => api.vision(true).then(() => qc.invalidateQueries({ queryKey: ['vision'] }))} className="ml-auto text-[11px] text-ink-3 underline">
          check again
        </button>
      </div>
    </div>
  );
}

/** Where ARK's disk space goes, with clean-up for what can be re-made or re-downloaded. */
export function StorageCard() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['storage'], queryFn: api.storage });
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const clean = async (id: 'cache' | 'vision' | 'uv-cache', label: string, bytes: number) => {
    if (!confirm(`Delete ${label} (${fmtBytes(bytes)})? It is re-made or downloaded again when needed.`)) return;
    setBusy(id);
    try {
      const r = await api.cleanStorage(id);
      setMsg(`Freed ${fmtBytes(r.freed)}.`);
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(null);
      qc.invalidateQueries({ queryKey: ['storage'] });
      qc.invalidateQueries({ queryKey: ['vision'] });
    }
  };
  const d = q.data;
  return (
    <div className="rounded-[8px] border border-line bg-panel-2 p-3 text-[12px]" data-testid="storage-card">
      <div className="flex items-center gap-2">
        <span className="grid h-7 w-7 place-items-center rounded-[6px] bg-raised text-ink">
          <HardDrive size={15} />
        </span>
        <div className="flex-1">
          <div className="text-[13px] font-semibold text-ink">Storage {d ? `· ${fmtBytes(d.total)}` : ''}</div>
          <div className="truncate text-[11px] text-ink-3" title={d?.dataDir}>
            {d ? `${d.dataDir}${d.free != null ? ` · ${fmtBytes(d.free)} free` : ''}` : 'Measuring…'}
          </div>
        </div>
        {d && window.ark?.openFolder && (
          <Button size="sm" variant="ghost" onClick={() => window.ark!.openFolder!(d.dataDir)}>
            <FolderOpen size={12} /> Open
          </Button>
        )}
        <button onClick={() => q.refetch()} className="text-[11px] text-ink-3 underline">
          refresh
        </button>
      </div>
      {q.isFetching && !d && <p className="mt-2 flex items-center gap-1.5 text-ink-3"><Loader2 size={12} className="animate-spin" /> Measuring folders…</p>}
      {d && (
        <div className="mt-2 space-y-1">
          {d.items.map((it) => {
            const share = d.total ? Math.min(1, it.bytes / Math.max(d.total, it.bytes)) : 0;
            return (
              <div key={it.id} className={cx('rounded-[6px] px-2 py-1.5', it.id === 'uv-cache' ? 'bg-gold/10' : 'bg-raised/60')} data-testid={`storage-${it.id}`}>
                <div className="flex items-center gap-2">
                  <span className="flex-1 font-semibold text-ink">{it.label}</span>
                  <span className="font-mono text-ink">{fmtBytes(it.bytes)}</span>
                  {it.cleanable && it.bytes > 0 && (
                    <button disabled={!!busy} onClick={() => clean(it.id as 'cache' | 'vision' | 'uv-cache', it.label, it.bytes)} className="rounded-[5px] px-1.5 text-[11px] text-rec hover:bg-rec/10 disabled:opacity-40">
                      {busy === it.id ? 'Deleting…' : it.id === 'vision' ? 'Remove' : 'Clean'}
                    </button>
                  )}
                  {window.ark?.openFolder && (
                    <button onClick={() => window.ark!.openFolder!(it.path)} className="text-ink-3 hover:text-ink" title={it.path}>
                      <FolderOpen size={12} />
                    </button>
                  )}
                </div>
                <div className="mt-1 h-1 overflow-hidden rounded-full bg-black/30">
                  <div className="h-full bg-gold/70" style={{ width: `${Math.max(1, share * 100)}%` }} />
                </div>
                <div className="mt-0.5 text-[10px] text-ink-3">{it.detail}</div>
              </div>
            );
          })}
        </div>
      )}
      {msg && <p className="mt-1.5 rounded-[6px] bg-payoff/10 px-2 py-1 text-payoff">{msg}</p>}
      <p className="mt-1.5 text-[10px] text-ink-3">Uninstalling ARK asks whether to delete the vision pack and caches, and separately whether to delete your projects and media.</p>
    </div>
  );
}
