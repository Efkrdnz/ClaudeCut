/** Smooth slow motion: make (or remove) a clip's optical-flow proxy, with progress per clip. */
import { create } from 'zustand';
import { clipEnd, flowFps, minSpeed, srcAt, updateClip, type Clip } from '@shared/edl';
import { api } from './api';
import { apply, useEdl } from './edlStore';

export const useFlowJobs = create<Record<string, { step: string; progress: number } | undefined>>(() => ({}));

/** Is the clip's proxy there and good enough for how slow it plays now? */
export function flowState(c: Clip): 'none' | 'ok' | 'stale' {
  if (!c.flow) return 'none';
  const a = srcAt(c, c.start);
  const b = srcAt(c, clipEnd(c));
  return a >= c.flow.from - 1e-3 && b <= c.flow.to + 1e-3 && c.flow.fps >= flowFps(minSpeed(c)) - 1e-3 ? 'ok' : 'stale';
}

/** Render the optical-flow proxy for clip `id`; resolves with a message for the editor. */
export async function makeSmooth(id: string): Promise<string> {
  const c = useEdl.getState().live?.clips.find((x) => x.id === id);
  if (!c?.src) return 'No clip.';
  const ms = minSpeed(c);
  if (ms >= 0.999) return 'Smooth slow-mo is for clips that play slower than 1×.';
  const from = Math.max(0, srcAt(c, c.start) - 1);
  const to = srcAt(c, clipEnd(c)) + 1;
  useFlowJobs.setState({ [id]: { step: 'Starting optical flow', progress: 0 } });
  try {
    const { job } = await api.flowProxy({ src: c.src, from, to, minSpeed: Math.max(0.02, ms) });
    let j = job;
    while (j.status === 'running') {
      await new Promise((r) => setTimeout(r, 900));
      j = await api.job(j.id);
      useFlowJobs.setState({ [id]: { step: j.step ?? 'Optical flow', progress: j.progress ?? 0 } });
    }
    if (j.status !== 'done') throw new Error(j.error ?? 'Optical flow failed');
    const r = j.result as { needed: boolean; reason?: string; flow?: Clip['flow'] };
    if (!r.needed || !r.flow) return r.reason ?? 'Already smooth.';
    // the clip may have moved meanwhile: update by id
    apply((e) => {
      const cur = e.clips.find((x) => x.id === id);
      return cur ? updateClip(e, id, { ...cur, flow: r.flow }) : e;
    }, 'Smooth slow-mo');
    return `Smooth slow-mo ready (${r.flow.fps} fps, optical flow).`;
  } finally {
    useFlowJobs.setState({ [id]: undefined });
  }
}
export const removeSmooth = (id: string) =>
  apply((e) => {
    const cur = e.clips.find((x) => x.id === id);
    return cur ? updateClip(e, id, { ...cur, flow: undefined }) : e;
  }, 'Normal slow-mo');
