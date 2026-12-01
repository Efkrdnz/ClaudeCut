import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Job } from '@shared/types';
import { api } from './api';

/** Poll a background job until it finishes, then refresh the given queries. */
export function useJob(initial: Job | null, invalidate: string[][] = []) {
  const [job, setJob] = useState<Job | null>(initial);
  const qc = useQueryClient();
  useEffect(() => setJob(initial), [initial]);
  useEffect(() => {
    if (!job || job.status !== 'running') return;
    const t = setInterval(async () => {
      try {
        const j = await api.job(job.id);
        setJob(j);
        if (j.status !== 'running') {
          clearInterval(t);
          invalidate.forEach((k) => qc.invalidateQueries({ queryKey: k }));
        }
      } catch {
        clearInterval(t);
      }
    }, 700);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job?.id, job?.status]);
  return job;
}
