import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Cpu, Eye } from 'lucide-react';
import type { Job } from '@shared/types';
import { api } from '../../lib/api';
import { useJob } from '../../lib/useJob';
import { Button, cx } from '../../ui';

/** Settings card: what ARK can see (Gemini) and follow (vision pack). */
export function VisionPackCard() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['vision'], queryFn: () => api.vision() });
  const [started, setStarted] = useState<Job | null>(null);
  const job = useJob(started, [['vision']]);
  const v = q.data;
  const running = job?.status === 'running';
  const install = async (tier: 'lite' | 'full') => {
    if (tier === 'full' && !confirm('Install the GPU vision pack? It downloads about 5 GB (PyTorch with CUDA + SAM 2) and needs an NVIDIA GPU.')) return;
    setStarted((await api.installVision(tier)).job);
  };
  const p = v?.pack;
  return (
    <div className="rounded-[8px] border border-line bg-panel-2 p-3 text-[12px]">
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
        <div className={cx('rounded-[6px] px-2 py-1.5', p?.backend ? 'bg-payoff/10 text-payoff' : 'bg-raised text-ink-3')}>
          <b>Follow + outline (vision pack)</b>
          <div>
            {p?.backend === 'sam2' ? `SAM 2 on ${p.device}` : p?.backend === 'opencv' ? `Lite (CPU tracker + GrabCut)${p.installed === 'full' ? ' · GPU part not working' : ''}` : 'not installed'}
          </div>
        </div>
      </div>
      {p?.errors?.length && p.installed !== 'none' ? <p className="mt-1.5 text-[11px] text-ink-3">{p.errors.join(' · ')}</p> : null}
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <Button size="sm" disabled={running} onClick={() => install('lite')}>
          <Cpu size={12} /> {p?.installed === 'none' || !p ? 'Install Lite (CPU, ~60 MB)' : 'Reinstall Lite'}
        </Button>
        <Button size="sm" variant="gold" disabled={running} onClick={() => install('full')}>
          Install GPU pack (SAM 2, NVIDIA, ~5 GB)
        </Button>
        <button onClick={() => api.vision(true).then(() => qc.invalidateQueries({ queryKey: ['vision'] }))} className="ml-auto text-[11px] text-ink-3 underline">
          check again
        </button>
      </div>
      {job && job.status !== 'done' && <p className={cx('mt-1.5', job.status === 'error' ? 'text-rec' : 'text-gold')}>{job.status === 'error' ? job.error : `${job.step}…`}</p>}
      {job?.status === 'done' && (job.result as any)?.warning && <p className="mt-1.5 text-gold">{(job.result as any).warning}</p>}
    </div>
  );
}
