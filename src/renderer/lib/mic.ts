/**
 * Recording from the microphone: a level meter while recording, and the take as a webm/opus blob
 * (the server turns it into AAC when it's imported as a Voice clip).
 */
import { useEffect, useRef, useState } from 'react';

export type MicState = 'idle' | 'starting' | 'recording';

export async function micDevices(): Promise<{ id: string; label: string }[]> {
  try {
    const all = await navigator.mediaDevices.enumerateDevices();
    return all.filter((d) => d.kind === 'audioinput').map((d, i) => ({ id: d.deviceId, label: d.label || `Microphone ${i + 1}` }));
  } catch {
    return [];
  }
}

export function useMic() {
  const [state, setState] = useState<MicState>('idle');
  const [level, setLevel] = useState(0);
  const [secs, setSecs] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const r = useRef<{ stream: MediaStream; rec: MediaRecorder; chunks: Blob[]; ctx: AudioContext; raf: number; t0: number } | null>(null);

  const cleanup = () => {
    const x = r.current;
    if (!x) return;
    cancelAnimationFrame(x.raf);
    x.stream.getTracks().forEach((t) => t.stop());
    void x.ctx.close().catch(() => {});
    r.current = null;
    setLevel(0);
  };
  useEffect(() => cleanup, []);

  const start = async (deviceId?: string | null) => {
    setError(null);
    setState('starting');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: deviceId ? { exact: deviceId } : undefined, echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
      const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus'].find((m) => MediaRecorder.isTypeSupported(m)) ?? '';
      const rec = new MediaRecorder(stream, mime ? { mimeType: mime, audioBitsPerSecond: 160_000 } : undefined);
      const chunks: Blob[] = [];
      rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      const ctx = new AudioContext();
      const an = ctx.createAnalyser();
      an.fftSize = 1024;
      ctx.createMediaStreamSource(stream).connect(an);
      const buf = new Float32Array(an.fftSize);
      const x = { stream, rec, chunks, ctx, raf: 0, t0: performance.now() };
      const tick = () => {
        an.getFloatTimeDomainData(buf);
        let peak = 0;
        for (const v of buf) peak = Math.max(peak, Math.abs(v));
        setLevel(peak);
        setSecs((performance.now() - x.t0) / 1000);
        x.raf = requestAnimationFrame(tick);
      };
      r.current = x;
      rec.start(250);
      tick();
      setState('recording');
    } catch (e) {
      cleanup();
      setState('idle');
      const m = (e as Error).name === 'NotAllowedError' ? 'The microphone was blocked: allow it for ARK in Windows Settings → Privacy → Microphone.' : (e as Error).message;
      setError(m);
    }
  };

  /** Stop and get the recording (null if nothing was recorded). */
  const stop = () =>
    new Promise<Blob | null>((resolve) => {
      const x = r.current;
      if (!x) return resolve(null);
      x.rec.onstop = () => {
        const blob = x.chunks.length ? new Blob(x.chunks, { type: x.rec.mimeType || 'audio/webm' }) : null;
        cleanup();
        setState('idle');
        resolve(blob);
      };
      x.rec.stop();
    });
  const cancel = () => {
    const x = r.current;
    if (x) x.rec.onstop = null;
    x?.rec.state !== 'inactive' && x?.rec.stop();
    cleanup();
    setState('idle');
  };
  return { state, level, secs, error, start, stop, cancel };
}
