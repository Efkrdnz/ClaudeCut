import { useEffect, useRef, useState } from 'react';
import type { Job } from '@shared/types';
import { useJob } from './useJob';

/** Start a server job and get its result once (busy / step / error for the UI). */
export function useRunJob<T>(onDone: (r: T) => void, invalidate: string[][] = []) {
  const [started, setStarted] = useState<Job | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const job = useJob(started, invalidate);
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    if (job?.status === 'done') (done.current(job.result as T), setStarted(null));
    if (job?.status === 'error') (setErr(job.error ?? 'That didn’t work'), setStarted(null));
  }, [job?.status]); // eslint-disable-line react-hooks/exhaustive-deps
  const run = async (start: () => Promise<{ job: Job }>) => {
    setErr(null);
    try {
      setStarted((await start()).job);
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  return { run, busy: !!started, step: job?.status === 'running' ? job.step : undefined, progress: job?.progress, err, setErr };
}
