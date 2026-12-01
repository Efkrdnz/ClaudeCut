import { nanoid } from 'nanoid';
import type { Job } from '../shared/types';

const jobs = new Map<string, Job>();

export interface JobCtx {
  step(step: string, progress: number): void;
}

/** Fire-and-forget background job; the renderer polls GET /api/jobs/:id. */
export function startJob(kind: string, fn: (ctx: JobCtx) => Promise<unknown>): Job {
  const job: Job = { id: nanoid(10), kind, status: 'running', step: 'Starting', progress: 0 };
  jobs.set(job.id, job);
  const ctx: JobCtx = {
    step(step, progress) {
      job.step = step;
      job.progress = progress;
    },
  };
  fn(ctx)
    .then((result) => Object.assign(job, { status: 'done', step: 'Done', progress: 1, result }))
    .catch((e: Error) => Object.assign(job, { status: 'error', error: e.message, step: 'Failed' }));
  return job;
}

export const getJob = (id: string) => jobs.get(id);
