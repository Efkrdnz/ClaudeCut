import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { addClips, edlDuration, newId } from '@shared/edl';
import { api } from '../../lib/api';
import { apply, useEdl } from '../../lib/edlStore';
import { initStudio, recordingElapsed, setSession, startRecording, stopRecording, useStudio } from '../../lib/studio';
import { Button, Empty } from '../../ui';

/**
 * Live: record another take into this timeline's session without leaving the editor, drop
 * markers while you record, then append the take to the end of the timeline.
 */
export function LivePanel({ sessionId }: { sessionId: string | null }) {
  const recording = useStudio((s) => s.recording);
  const processing = useStudio((s) => s.processing);
  const ready = useStudio((s) => s.ready);
  const studioSession = useStudio((s) => s.sessionId);
  const takes = useQuery({ queryKey: ['takes', sessionId], queryFn: () => api.takes(sessionId!), enabled: !!sessionId, refetchInterval: processing ? 1500 : false });
  const [err, setErr] = useState<string | null>(null);
  const [, tick] = useState(0);

  useEffect(() => {
    initStudio();
    const t = setInterval(() => tick((n) => n + 1), 200);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    if (sessionId && studioSession !== sessionId && !useStudio.getState().recording) setSession(sessionId);
  }, [sessionId, studioSession]);

  if (!sessionId) return <Empty title="Live">This timeline has no filming session.</Empty>;

  const toggle = async () => {
    setErr(null);
    try {
      if (recording) await stopRecording();
      else await startRecording();
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  const mark = () => {
    const t = useEdl.getState().playhead;
    apply((e) => ({ ...e, markers: [...e.markers, { t, label: `Live mark ${e.markers.length + 1}` }] }), 'Marker');
  };
  const latest = (takes.data ?? []).find((t) => t.status === 'ready');
  const append = () => {
    if (!latest) return;
    const f = latest.files[0];
    apply((e) => {
      const at = edlDuration(e);
      const link = newId();
      return addClips(e, [
        { id: newId(), lane: 'V1', start: at, duration: latest.duration, src: f.mp4!, in: 0, muted: true, linkId: link, name: `Take ${latest.idx}` },
        { id: newId(), lane: 'A1', start: at, duration: latest.duration, src: f.mp4!, in: 0, linkId: link, name: `Take ${latest.idx} voice` },
      ]);
    }, `Append take ${latest.idx}`);
  };

  return (
    <div className="flex h-full flex-col gap-2 rounded-[8px] border border-line bg-panel-2 p-3 text-[12px]">
      <div className="text-[13px] font-semibold">Live</div>
      <p className="text-ink-3">Record straight into this session with the Studio’s cameras and mixer. The prompter (if open) follows.</p>
      <button
        onClick={toggle}
        disabled={!ready}
        className={`flex h-11 items-center justify-center gap-2 rounded-[8px] text-[14px] font-bold ${recording ? 'bg-rec text-white' : 'btn-dark text-rec'}`}
      >
        <span className={`h-3 w-3 rounded-full ${recording ? 'animate-pulse bg-white' : 'bg-rec'}`} />
        {recording ? `Stop · ${recordingElapsed().toFixed(1)} s` : 'Record take'}
      </button>
      <Button size="sm" onClick={mark}>
        Drop marker at playhead
      </Button>
      {processing && <p className="text-gold">Processing the take…</p>}
      {err && <p className="text-rec">{err}</p>}
      <div className="mt-auto space-y-1.5">
        {latest && (
          <p className="text-ink-3">
            Latest: take {latest.idx}, {latest.duration.toFixed(1)} s
          </p>
        )}
        <Button size="sm" variant="gold" className="w-full" disabled={!latest} onClick={append}>
          Append latest take to timeline
        </Button>
      </div>
    </div>
  );
}
