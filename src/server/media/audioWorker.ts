/**
 * Beat / loudness analysis on a worker thread: on a long song it's seconds of number crunching, which
 * would otherwise hold up every other request to the backend (the preview, saving, the chat).
 */
import { parentPort } from 'node:worker_threads';
import { analyseAudio } from '../../shared/beats';

parentPort?.on('message', (m: { samples: Float32Array; sr: number }) => {
  try {
    parentPort!.postMessage({ ok: true, a: analyseAudio(m.samples, m.sr) });
  } catch (e) {
    parentPort!.postMessage({ ok: false, error: (e as Error).message });
  }
});
