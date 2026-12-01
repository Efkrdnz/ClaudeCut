import { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link2, Upload } from 'lucide-react';
import type { Job } from '@shared/types';
import { api } from '../../lib/api';
import { useUi } from '../../lib/store';
import { useJob } from '../../lib/useJob';
import { Button, cx } from '../../ui';

/** Paste a reel URL or drop a video file → analyze. */
export function NewSwipe() {
  const [url, setUrl] = useState('');
  const [drag, setDrag] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [started, setStarted] = useState<Job | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const { brandId, selectSwipe } = useUi();
  const qc = useQueryClient();
  const job = useJob(started, [['swipes'], ['swipe'], ['usage']]);
  const status = useQuery({ queryKey: ['status'], queryFn: api.status, staleTime: 60_000 });

  const go = async (p: Promise<{ id: string; job: Job }>) => {
    setErr(null);
    try {
      const r = await p;
      selectSwipe(r.id);
      setStarted(r.job);
      qc.invalidateQueries({ queryKey: ['swipes'] });
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  const running = job?.status === 'running';
  const s = status.data;

  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        setDrag(true);
      }}
      onDragLeave={() => setDrag(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDrag(false);
        const f = e.dataTransfer.files[0];
        if (f) go(api.analyzeFile(f, brandId));
      }}
      className={cx('rounded-[10px] border border-dashed p-3', drag ? 'border-gold bg-gold/5' : 'border-line')}
    >
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (url.trim()) go(api.analyzeUrl(url.trim(), brandId));
        }}
      >
        <div className="field flex h-9 flex-1 items-center gap-2 px-3">
          <Link2 size={14} className="text-ink-3" />
          <input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="Paste a reel / short URL, or drop a video here"
            className="h-full flex-1 bg-transparent outline-none placeholder:text-ink-3"
          />
        </div>
        <Button variant="gold" type="submit" disabled={running || !url.trim()}>
          Analyze
        </Button>
        <Button type="button" onClick={() => fileRef.current?.click()} disabled={running} title="Analyze a video file">
          <Upload size={14} /> File
        </Button>
        <input
          ref={fileRef}
          type="file"
          accept="video/*"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) go(api.analyzeFile(f, brandId));
            e.target.value = '';
          }}
        />
      </form>

      {job && job.status !== 'done' && (
        <div className="mt-2.5">
          <div className="flex justify-between text-[12px]">
            <span className={job.status === 'error' ? 'text-rec' : 'text-ink-2'}>{job.status === 'error' ? job.error : `${job.step}…`}</span>
            {running && <span className="font-mono text-ink-3">{Math.round(job.progress * 100)}%</span>}
          </div>
          {running && (
            <div className="mt-1 h-1 overflow-hidden rounded-full bg-raised">
              <div className="h-full bg-gold transition-[width]" style={{ width: `${job.progress * 100}%` }} />
            </div>
          )}
        </div>
      )}
      {err && <p className="mt-2 text-[12px] text-rec">{err}</p>}

      {s && (
        <div className="mt-2.5 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-ink-3">
          <Dot ok={s.gemini.available} label={s.gemini.available ? `Shot labels: Gemini (${s.gemini.model})` : 'Shot labels: add GEMINI_API_KEY'} />
          <Dot ok={s.whisper.available} label={s.whisper.available ? 'Transcript: whisper.cpp' : s.gemini.available ? 'Transcript: Gemini (approx.)' : 'Transcript: off'} warn={!s.whisper.available && s.gemini.available} />
          <Dot ok={s.claude.available} label={s.claude.available ? `Claude: ${s.claude.via === 'cli' ? 'subscription (CLI)' : 'API key'}` : 'Claude: not found'} />
          <Dot ok={s.ffmpeg.available} label="ffmpeg" />
        </div>
      )}
    </div>
  );
}

function Dot({ ok, warn, label }: { ok: boolean; warn?: boolean; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className={cx('h-1.5 w-1.5 rounded-full', ok ? 'bg-payoff' : warn ? 'bg-gold' : 'bg-rec')} />
      {label}
    </span>
  );
}
