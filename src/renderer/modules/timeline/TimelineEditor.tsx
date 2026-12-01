import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Bot,
  Download,
  Hand,
  MousePointer2,
  Pause,
  Play,
  Redo2,
  Scissors,
  SkipBack,
  SkipForward,
  Sparkles,
  StepBack,
  StepForward,
  Type,
  Undo2,
  ZoomIn,
  ChevronsLeftRightEllipsis,
  ArrowLeftToLine,
} from 'lucide-react';
import { deleteClips, edlDuration, normaliseEdl, splitAt, type Edl } from '@shared/edl';
import { CAPTION_STYLES } from '@shared/captions';
import type { AutoCutReport, Job } from '@shared/types';
import { api } from '../../lib/api';
import {
  apply,
  flushSave,
  loadEdl,
  redo,
  redoLabel,
  setPlayhead,
  setPlaying,
  setTool,
  setZoom,
  undo,
  undoLabel,
  unloadEdl,
  useEdl,
  type Tool,
} from '../../lib/edlStore';
import { useJob } from '../../lib/useJob';
import { Button, cx, Empty } from '../../ui';
import { Preview } from './Preview';
import { Lanes } from './Lanes';
import { SidePanel } from './SidePanel';
import { LivePanel } from './LivePanel';
import { CommandBar } from './CommandBar';

const TOOLS: { id: Tool; icon: React.ReactNode; label: string; key: string }[] = [
  { id: 'select', icon: <MousePointer2 size={15} />, label: 'Select / move / trim', key: 'V' },
  { id: 'razor', icon: <Scissors size={15} />, label: 'Razor (split a clip where you click)', key: 'B' },
  { id: 'ripple', icon: <ArrowLeftToLine size={15} />, label: 'Ripple delete (click a clip: remove it and close the gap)', key: 'R' },
  { id: 'slip', icon: <ChevronsLeftRightEllipsis size={15} />, label: 'Slip (drag to change which part of the source shows)', key: 'Y' },
  { id: 'hand', icon: <Hand size={15} />, label: 'Hand', key: 'H' },
  { id: 'zoom', icon: <ZoomIn size={15} />, label: 'Zoom (click to zoom in, Alt-click out)', key: 'Z' },
  { id: 'text', icon: <Type size={15} />, label: 'Text (click a T1/T2/G1 lane to add)', key: 'T' },
];

const fmt = (t: number) => {
  const m = Math.floor(t / 60);
  const s = t % 60;
  return `${String(m).padStart(2, '0')}:${s.toFixed(2).padStart(5, '0')}`;
};

export function TimelineEditor({ timelineId }: { timelineId: string }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['timeline', timelineId], queryFn: () => api.timeline(timelineId) });
  const live = useEdl((s) => s.live);
  const loadedId = useEdl((s) => s.timelineId);
  const [tab, setTab] = useState<'reel' | 'live' | 'pip'>('reel');
  const [acJob, setAcJob] = useState<Job | null>(null);
  const [exJob, setExJob] = useState<Job | null>(null);
  const [report, setReport] = useState<AutoCutReport | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const autocut = useJob(acJob, [['usage']]);
  const exporting = useJob(exJob, [['timeline', timelineId]]);

  useEffect(() => {
    if (q.data) loadEdl(q.data.id, normaliseEdl(q.data.edl));
  }, [q.data]);
  useEffect(() => () => unloadEdl(), [timelineId]);
  useEffect(() => {
    if (live) setTab(live.mode === 'pip' ? 'pip' : tab === 'live' ? 'live' : 'reel');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live?.mode]);

  // AutoCut result → one undoable step
  useEffect(() => {
    if (autocut?.status === 'done') {
      const r = autocut.result as { edl: Edl; report: AutoCutReport };
      apply((e) => ({ ...normaliseEdl(r.edl), mode: e.mode, pip: e.pip }), 'AutoCut');
      setReport(r.report);
      setPlayhead(0);
    }
    if (autocut?.status === 'error') setErr(autocut.error ?? 'AutoCut failed');
  }, [autocut?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (exporting?.status === 'error') setErr(exporting.error ?? 'Export failed');
  }, [exporting?.status]);

  // Keyboard
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(t?.tagName)) return;
      const s = useEdl.getState();
      if (!s.live) return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 'z') {
        e.shiftKey ? redo() : undo();
      } else if (mod && e.key.toLowerCase() === 'y') redo();
      else if (mod && e.key.toLowerCase() === 's') flushSave();
      else if (e.key === ' ') setPlaying(!s.playing);
      else if (e.key === 'Delete' || e.key === 'Backspace') {
        if (s.selection.length) apply((x) => deleteClips(x, s.selection, e.shiftKey), e.shiftKey ? 'Ripple delete' : 'Delete');
      } else if (e.key.toLowerCase() === 'c' && !mod) apply((x) => splitAt(x, s.playhead), 'Cut at playhead');
      else if (e.key === 'ArrowLeft') setPlayhead(s.playhead - (e.shiftKey ? 1 : 1 / 30));
      else if (e.key === 'ArrowRight') setPlayhead(s.playhead + (e.shiftKey ? 1 : 1 / 30));
      else if ((e.key === 'm' || e.key === 'M') && !mod) {
        const t = s.playhead;
        apply((x) => ({ ...x, markers: [...x.markers, { t: Math.round(t * 1000) / 1000, label: `M${x.markers.length + 1}` }].sort((a, b) => a.t - b.t) }), 'Marker');
      } else if (e.key === 'Home') setPlayhead(0);
      else if (e.key === 'End') setPlayhead(edlDuration(s.live));
      else if (e.key === '=' || e.key === '+') setZoom(s.zoom * 1.25);
      else if (e.key === '-') setZoom(s.zoom / 1.25);
      else {
        const tool = TOOLS.find((x) => x.key.toLowerCase() === e.key.toLowerCase());
        if (!tool || mod) return;
        setTool(tool.id);
      }
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  if (q.isError) return <Empty title="Timeline not found" />;
  if (!q.data || !live || loadedId !== timelineId) return <Empty title="Loading timeline…" />;
  const t = q.data;
  const lastExport = t.exports[0];
  const running = autocut?.status === 'running';

  const runAutoCut = async () => {
    setErr(null);
    setReport(null);
    await flushSave();
    try {
      setAcJob((await api.autocut(timelineId)).job);
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  const runExport = async () => {
    setErr(null);
    await flushSave();
    try {
      setExJob((await api.exportTimeline(timelineId)).job);
      qc.invalidateQueries({ queryKey: ['timeline', timelineId] });
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col gap-2 overflow-y-auto p-2">
      {/* Tabs row */}
      <div className="flex flex-wrap items-center gap-1.5">
        {(
          [
            ['reel', 'Make Reel'],
            ['live', '● Live'],
            ['pip', 'PiP'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            onClick={() => {
              setTab(id);
              if (id === 'pip' && live.mode !== 'pip') apply((e) => ({ ...e, mode: 'pip' }), 'PiP mode');
              if (id === 'reel' && live.mode !== 'reel') apply((e) => ({ ...e, mode: 'reel' }), 'Reel mode');
            }}
            className={cx('h-8 rounded-[7px] px-3 text-[12px] font-semibold', tab === id ? 'btn-gold' : 'btn-dark')}
          >
            {label}
          </button>
        ))}
        <div className="flex-1" />
        <Button size="sm" className="h-8" variant="gold" onClick={runAutoCut} disabled={running || !t.session_id} title={t.session_id ? 'Claude edits the takes to the swipe’s pacing' : 'This timeline has no filming session'}>
          <Sparkles size={14} /> {running ? `${autocut?.step ?? 'AutoCut'}…` : 'AutoCut'}
        </Button>
        <Button size="sm" className="h-8" onClick={runExport} disabled={exporting?.status === 'running' || edlDuration(live) === 0}>
          <Download size={14} /> {exporting?.status === 'running' ? `Export ${Math.round(exporting.progress * 100)}%` : 'Export'}
        </Button>
      </div>
      {lastExport && (
        <div className="flex items-center gap-2 text-[12px]">
          <a href={lastExport.url} target="_blank" rel="noreferrer" className="rounded-[5px] border border-gold/60 px-2 py-0.5 font-semibold text-gold hover:bg-gold/10">
            Last export
          </a>
          <span className="text-ink-3">
            {new Date(lastExport.created_at + 'Z').toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} · {lastExport.meta.duration?.toFixed(1)} s · {lastExport.meta.lufs?.toFixed(1)} LUFS
            {lastExport.meta.bytes ? ` · ${(lastExport.meta.bytes / 1e6).toFixed(1)} MB` : ''}
          </span>
          {lastExport.srt && (
            <a href={lastExport.srt} download className="text-ink-3 underline hover:text-ink">
              .srt
            </a>
          )}
        </div>
      )}
      <CommandBar timelineId={timelineId} />
      {err && <p className="rounded-[6px] border border-rec/50 bg-rec/10 px-2 py-1 text-[12px] text-rec">{err}</p>}
      {report && <ReportBar r={report} onClose={() => setReport(null)} />}

      {/* Preview + side panel */}
      <div className="flex min-h-[240px] shrink-0 gap-2" style={{ height: 'min(44%, 520px)' }}>
        <div className="flex min-w-0 flex-1 flex-col items-center gap-1.5">
          <div className="relative min-h-0 w-full flex-1">
            <Preview />
          </div>
          <Transport />
        </div>
        <div className="w-[300px] shrink-0">{tab === 'live' ? <LivePanel sessionId={t.session_id} /> : <SidePanel sessionId={t.session_id} tab={tab} />}</div>
      </div>

      {/* Toolbar */}
      <Toolbar />

      {/* Lanes */}
      <div className="flex min-h-[350px] flex-1 flex-col">
        <Lanes />
      </div>
    </div>
  );
}

function ReportBar({ r, onClose }: { r: AutoCutReport; onClose(): void }) {
  return (
    <div className="flex items-start gap-2 rounded-[8px] border border-gold/50 bg-gold/10 px-3 py-2 text-[12px]">
      <Bot size={15} className="mt-0.5 shrink-0 text-gold" />
      <div className="flex-1 leading-snug">
        <b>AutoCut done</b> ({r.director === 'claude' ? 'Claude directed' : 'rules'}, transcript: {r.transcriptSource}): {r.shots} shots, {r.duration} s
        {r.targetDuration ? ` vs ${Math.round(r.targetDuration)} s format` : ''} · {r.takesUsed} take(s) used · {r.retakesDropped} other deliveries dropped · {r.fillersRemoved} fillers and{' '}
        {r.silenceRemoved} s of pauses cut
        {r.missingShots.length > 0 && <span className="text-rec"> · not recorded: shot {r.missingShots.join(', ')}</span>}
        {r.placeholders > 0 && <span className="text-gold"> · {r.placeholders} b-roll slot(s) to fill</span>}. Undo (Ctrl+Z) restores the previous edit.
      </div>
      <button onClick={onClose} className="text-ink-3 hover:text-ink">
        ×
      </button>
    </div>
  );
}

function Transport() {
  const playing = useEdl((s) => s.playing);
  const playhead = useEdl((s) => s.playhead);
  const live = useEdl((s) => s.live)!;
  const dur = edlDuration(live);
  const cuts = [...new Set(live.clips.filter((c) => c.lane === 'V1' || c.lane === 'V2').flatMap((c) => [c.start, c.start + c.duration]))].sort((a, b) => a - b);
  const prevCut = () => setPlayhead([...cuts].reverse().find((c) => c < playhead - 0.01) ?? 0);
  const nextCut = () => setPlayhead(cuts.find((c) => c > playhead + 0.01) ?? dur);
  const B = ({ children, onClick, title }: { children: React.ReactNode; onClick(): void; title: string }) => (
    <button title={title} onClick={onClick} className="grid h-8 w-8 place-items-center rounded-[7px] text-ink-2 hover:bg-raised hover:text-ink">
      {children}
    </button>
  );
  return (
    <div className="flex items-center gap-1 rounded-[8px] border border-line bg-panel-2 px-2 py-1">
      <B title="Start (Home)" onClick={() => setPlayhead(0)}>
        <SkipBack size={15} />
      </B>
      <B title="Previous cut" onClick={prevCut}>
        <StepBack size={15} />
      </B>
      <button title="Play / pause (Space)" onClick={() => setPlaying(!playing)} className="grid h-8 w-10 place-items-center rounded-[7px] bg-raised text-ink hover:bg-line">
        {playing ? <Pause size={16} /> : <Play size={16} />}
      </button>
      <B title="Next cut" onClick={nextCut}>
        <StepForward size={15} />
      </B>
      <B title="End (End)" onClick={() => setPlayhead(dur)}>
        <SkipForward size={15} />
      </B>
      <span className="ml-1 font-mono text-[12px] tabular-nums text-ink">{fmt(playhead)}</span>
      <span className="font-mono text-[12px] text-ink-3">/ {fmt(dur)}</span>
    </div>
  );
}

function Toolbar() {
  const tool = useEdl((s) => s.tool);
  const zoom = useEdl((s) => s.zoom);
  const live = useEdl((s) => s.live)!;
  const saving = useEdl((s) => s.saving);
  const savedAt = useEdl((s) => s.savedAt);
  const error = useEdl((s) => s.error);
  useEdl((s) => s.past.length + s.future.length); // re-render on history change
  const u = undoLabel();
  const r = redoLabel();
  return (
    <div className="flex flex-wrap items-center gap-1 rounded-[8px] border border-line bg-panel-2 px-2 py-1">
      {TOOLS.map((t) => (
        <button
          key={t.id}
          title={`${t.label} (${t.key})`}
          onClick={() => setTool(t.id)}
          className={cx('grid h-8 w-8 place-items-center rounded-[7px]', tool === t.id ? 'bg-setup/25 text-setup ring-1 ring-setup/60' : 'text-ink-2 hover:bg-raised')}
        >
          {t.icon}
        </button>
      ))}
      <span className="mx-1 h-5 w-px bg-line" />
      <button title={u ? `Undo ${u} (Ctrl+Z)` : 'Nothing to undo'} disabled={!u} onClick={undo} className="grid h-8 w-8 place-items-center rounded-[7px] text-ink-2 hover:bg-raised disabled:opacity-30">
        <Undo2 size={15} />
      </button>
      <button title={r ? `Redo ${r} (Ctrl+Shift+Z)` : 'Nothing to redo'} disabled={!r} onClick={redo} className="grid h-8 w-8 place-items-center rounded-[7px] text-ink-2 hover:bg-raised disabled:opacity-30">
        <Redo2 size={15} />
      </button>
      <select
        value={live.captionStyle}
        onChange={(e) => apply((x) => ({ ...x, captionStyle: e.target.value }), 'Caption style')}
        className="field ml-1 h-8 px-2 text-[12px]"
        title="Caption style"
      >
        {CAPTION_STYLES.map((s) => (
          <option key={s.id} value={s.id}>
            {s.label}
          </option>
        ))}
      </select>
      <select
        value={`${live.width}x${live.height}`}
        onChange={(e) => {
          const [w, h] = e.target.value.split('x').map(Number);
          apply((x) => ({ ...x, width: w, height: h }), 'Format');
        }}
        className="field ml-1 h-8 px-2 text-[12px]"
        title="Output format"
      >
        <option value="1080x1920">9:16 · Reels/Shorts</option>
        <option value="1920x1080">16:9 · YouTube/gameplay</option>
        <option value="1080x1080">1:1 · Square</option>
        <option value="1080x1350">4:5 · Feed</option>
      </select>
      <span className="ml-2 flex items-center gap-1 text-[11px] text-ink-3" title="Press M while watching to mark moments (e.g. each pickup), then say “at the markers …”">
        <span className="h-0 w-0 border-x-[4px] border-b-[7px] border-x-transparent border-b-gold" /> {live.markers.length} marker{live.markers.length === 1 ? '' : 's'} (M)
        {live.markers.length > 0 && (
          <button onClick={() => apply((x) => ({ ...x, markers: [] }), 'Clear markers')} className="ml-1 underline hover:text-ink">
            clear
          </button>
        )}
      </span>
      <div className="flex-1" />
      <span className="text-[11px] text-ink-3">{error ? <span className="text-rec">not saved: {error}</span> : saving ? 'saving…' : savedAt ? 'saved' : ''}</span>
      <button onClick={() => setZoom(zoom / 1.25)} className="grid h-8 w-8 place-items-center rounded-[7px] text-ink-2 hover:bg-raised" title="Zoom out (-)">
        −
      </button>
      <input type="range" min={8} max={600} value={zoom} onChange={(e) => setZoom(Number(e.target.value))} className="w-24 accent-[var(--color-gold)]" aria-label="Zoom" />
      <button onClick={() => setZoom(zoom * 1.25)} className="grid h-8 w-8 place-items-center rounded-[7px] text-ink-2 hover:bg-raised" title="Zoom in (+)">
        +
      </button>
    </div>
  );
}
