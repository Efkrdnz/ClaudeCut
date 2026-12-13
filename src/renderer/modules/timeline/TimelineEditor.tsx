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
  Copy,
  Diamond,
  Trash2,
  TextCursorInput,
  SlidersHorizontal,
  Activity,
} from 'lucide-react';
import { ScopesPanel } from './Scopes';
import { useUi } from '../../lib/store';
import { keyframeAt, TEXT_DEFAULT, toggleKeyframe, type Prop } from '@shared/anim';
import { addClips, clipEnd, deleteClips, edlDuration, newId, normaliseEdl, splitAt, type Clip, type Edl } from '@shared/edl';
import { CAPTION_STYLES } from '@shared/captions';
import { VFX, type VfxKind } from '@shared/vfx';
import type { AutoCutReport, Job } from '@shared/types';
import { api } from '../../lib/api';
import {
  apply,
  flushSave,
  loadEdl,
  redo,
  redoLabel,
  select,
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
import { GraphicsMenu } from './Graphics';
import { Lanes } from './Lanes';
import { SidePanel } from './SidePanel';
import { LivePanel } from './LivePanel';
import { ChatPanel } from './CommandBar';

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

// ── Editing actions (toolbar + shortcuts) ──
/** Split the selected clips at the playhead (or everything under it when nothing is selected). */
function splitHere() {
  const s = useEdl.getState();
  const sel = s.live?.clips.filter((c) => s.selection.includes(c.id) && s.playhead > c.start && s.playhead < clipEnd(c)) ?? [];
  if (!sel.length) return apply((x) => splitAt(x, s.playhead), 'Split');
  apply((x) => {
    const linked = new Set(sel.flatMap((c) => [c.id, ...x.clips.filter((y) => c.linkId && y.linkId === c.linkId).map((y) => y.id)]));
    const keep = x.clips.filter((c) => !linked.has(c.id));
    const cut = splitAt({ ...x, clips: x.clips.filter((c) => linked.has(c.id)) }, s.playhead);
    return { ...x, clips: [...keep, ...cut.clips] };
  }, 'Split');
}
function duplicateSel() {
  const s = useEdl.getState();
  if (!s.live || !s.selection.length) return;
  const ids: string[] = [];
  apply((x) => {
    const src = x.clips.filter((c) => s.selection.includes(c.id));
    const add: Clip[] = [];
    const links = new Map<string, string>();
    for (const c of src) {
      const group = [c, ...x.clips.filter((y) => c.linkId && y.linkId === c.linkId && y.id !== c.id && !s.selection.includes(y.id))];
      for (const g of group) {
        const link = g.linkId ? (links.get(g.linkId) ?? links.set(g.linkId, newId()).get(g.linkId)) : undefined;
        const id = newId();
        if (g.id === c.id) ids.push(id);
        add.push({ ...g, id, start: clipEnd(c) + (g.start - c.start), linkId: link, group: undefined });
      }
    }
    return addClips(x, add);
  }, 'Duplicate');
  select(ids);
}
function addText() {
  const s = useEdl.getState();
  if (!s.live) return;
  const id = newId();
  apply((x) => addClips(x, [{ id, lane: 'T2', start: s.playhead, duration: 3, text: 'Your text', textStyle: { ...TEXT_DEFAULT } }]), 'Add text');
  select([id]);
}
/** Adjustment layer on X1 from the playhead to the end (colours everything underneath). */
function addAdjustLayer() {
  const s = useEdl.getState();
  if (!s.live) return;
  const id = newId();
  const end = Math.max(s.playhead + 3, edlDuration(s.live));
  apply((x) => addClips(x, [{ id, lane: 'X1', start: s.playhead, duration: end - s.playhead, fx: { type: 'adjust', color: { contrast: 0.1, saturation: 0.15 } }, name: 'Adjustment' }]), 'Add adjustment layer');
  select([id]);
}

/** A picture effect on X1 at the playhead (2 s, or over the selected clip). */
function addEffect(kind: VfxKind) {
  const s = useEdl.getState();
  if (!s.live) return;
  const sel = s.live.clips.find((c) => c.id === s.selection[0] && c.lane !== 'X1');
  const start = sel ? sel.start : s.playhead;
  const dur = sel ? sel.duration : 2;
  const id = newId();
  apply((x) => addClips(x, [{ id, lane: 'X1', start, duration: dur, fx: { type: 'vfx', kind, amount: 0.6 }, name: VFX.find((v) => v.id === kind)!.label }]), `Add effect: ${kind}`);
  select([id]);
}
function EffectsMenu() {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative">
      <button title="Effects: glitch, VHS, grain, blur, … on the picture (at the playhead, or over the selected clip)" onClick={() => setOpen(!open)} className="flex h-8 items-center gap-1 rounded-[7px] px-2 text-[12px] font-semibold text-ink-2 hover:bg-raised" aria-label="Add effect" data-testid="effects-menu">
        <Sparkles size={15} /> Effects
      </button>
      {open && (
        <div className="absolute bottom-9 left-0 z-40 grid w-[300px] grid-cols-2 gap-1 rounded-[8px] border border-line bg-panel-2 p-1.5 shadow-2xl" onMouseLeave={() => setOpen(false)}>
          {VFX.map((v) => (
            <button
              key={v.id}
              onClick={() => {
                addEffect(v.id);
                setOpen(false);
              }}
              className="rounded-[6px] px-2 py-1 text-left hover:bg-raised"
              data-testid={`vfx-${v.id}`}
            >
              <div className="text-[12px] font-semibold text-ink">{v.label}</div>
              <div className="text-[10px] leading-tight text-ink-3">{v.hint}</div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** CapCut's keyframe button: key every transform property of the selected clip at the playhead (or remove them). */
function keyAll() {
  const s = useEdl.getState();
  const c = s.live?.clips.find((x) => x.id === s.selection[0]);
  if (!c || s.playhead < c.start || s.playhead > clipEnd(c)) return;
  const rel = s.playhead - c.start;
  const props: Prop[] = c.lane.startsWith('A') ? ['volume'] : ['x', 'y', 'scale', 'rotation', 'opacity'];
  const on = props.some((p) => keyframeAt(c, p, rel));
  apply((x) => ({ ...x, clips: x.clips.map((y) => (y.id === c.id ? props.reduce((acc, p) => (!!keyframeAt(acc, p, rel) === on ? toggleKeyframe(acc, p, rel) : acc), y) : y)) }), on ? 'Remove keyframes' : 'Add keyframes');
}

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
  const editorMode = useUi((s) => s.mode) === 'editor';
  const [scopes, setScopes] = useState(false);
  const [lanesH, setLanesH] = useState(() => {
    try {
      return Number(localStorage.getItem('ark.lanesH')) || 300;
    } catch {
      return 300;
    }
  });
  // the AI chat: docked on the right, resizable, Ctrl+J shows / hides it
  const [chat, setChat] = useState<{ open: boolean; w: number }>(() => {
    try {
      return { open: true, w: 360, ...JSON.parse(localStorage.getItem('ark.chat') ?? '{}') };
    } catch {
      return { open: true, w: 360 };
    }
  });
  const setChatSaved = (c: { open: boolean; w: number }) => {
    setChat(c);
    try {
      localStorage.setItem('ark.chat', JSON.stringify(c));
    } catch {
      /* ignore */
    }
  };
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'j') {
        e.preventDefault();
        setChat((c) => {
          const n = { ...c, open: !c.open };
          try {
            localStorage.setItem('ark.chat', JSON.stringify(n));
          } catch {
            /* ignore */
          }
          return n;
        });
      }
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);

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
      } else if ((e.key.toLowerCase() === 'c' && !mod) || (mod && e.key.toLowerCase() === 'b')) splitHere();
      else if (mod && e.key.toLowerCase() === 'd') duplicateSel();
      else if (mod && e.key.toLowerCase() === 'a') select(s.live.clips.filter((c) => !s.live!.lanes.find((l) => l.id === c.lane)?.locked).map((c) => c.id));
      else if (e.key === 'Escape') select([]);
      else if ((e.key === 'k' || e.key === 'K') && !mod) keyAll();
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
    <div className="flex h-full min-h-0 gap-2 overflow-hidden p-2">
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
      {/* Tabs row */}
      <div className="flex flex-wrap items-center gap-1.5">
        {editorMode && <span className="truncate text-[14px] font-semibold text-ink">{t.name}</span>}
        {(editorMode ? [] : ([
            ['reel', 'Make Reel'],
            ['live', '● Live'],
            ['pip', 'PiP'],
          ] as const)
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
        {!chat.open && (
          <Button size="sm" className="h-8" onClick={() => setChatSaved({ ...chat, open: true })} title="Show the AI editor chat (Ctrl+J)" data-testid="chat-open">
            <Bot size={14} /> AI editor
          </Button>
        )}
        {(!editorMode || t.session_id) && <Button size="sm" className="h-8" variant="gold" onClick={runAutoCut} disabled={running || !t.session_id} title={t.session_id ? 'Claude edits the takes to the swipe’s pacing' : 'This timeline has no filming session'}>
          <Sparkles size={14} /> {running ? `${autocut?.step ?? 'AutoCut'}…` : 'AutoCut'}
        </Button>}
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
      {err && <p className="rounded-[6px] border border-rec/50 bg-rec/10 px-2 py-1 text-[12px] text-rec">{err}</p>}
      {report && <ReportBar r={report} onClose={() => setReport(null)} />}

      {/* Preview + side panel */}
      <div className="flex min-h-[220px] flex-1 gap-2">
        <div className="flex min-w-0 flex-1 flex-col items-center gap-1.5">
          <div className="relative min-h-0 w-full flex-1">
            <Preview />
            {scopes && <ScopesPanel onClose={() => setScopes(false)} />}
          </div>
          <Transport scopes={scopes} toggleScopes={() => setScopes(!scopes)} />
        </div>
        <div className="w-[330px] shrink-0">{tab === 'live' ? <LivePanel sessionId={t.session_id} /> : <SidePanel sessionId={t.session_id} tab={tab} />}</div>
      </div>

      <div
        className="-my-1 h-2 shrink-0 cursor-row-resize rounded bg-transparent hover:bg-gold/40"
        title="Drag to resize the timeline"
        onPointerDown={(ev) => {
          const y0 = ev.clientY;
          const h0 = lanesH;
          const move = (m: PointerEvent) => setLanesH(Math.max(160, Math.min(window.innerHeight - 320, h0 - (m.clientY - y0))));
          const up = () => {
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
            setLanesH((h) => {
              try {
                localStorage.setItem('ark.lanesH', String(h));
              } catch {
                /* ignore */
              }
              return h;
            });
          };
          window.addEventListener('pointermove', move);
          window.addEventListener('pointerup', up);
        }}
      />
      {/* Toolbar */}
      <Toolbar />

      {/* Lanes (drag the bar above the toolbar to resize) */}
      <div className="flex shrink-0 flex-col" style={{ height: lanesH }}>
        <Lanes />
      </div>
    </div>
      {chat.open && (
        <div className="relative flex shrink-0" style={{ width: chat.w }}>
          <div
            className="absolute -left-1.5 bottom-0 top-0 z-10 w-2 cursor-col-resize rounded hover:bg-gold/40"
            title="Drag to resize the chat"
            onPointerDown={(ev) => {
              const x0 = ev.clientX;
              const w0 = chat.w;
              let w = w0;
              const move = (m: PointerEvent) => {
                w = Math.max(280, Math.min(Math.round(window.innerWidth * 0.45), w0 - (m.clientX - x0)));
                setChat((c) => ({ ...c, w }));
              };
              const up = () => {
                window.removeEventListener('pointermove', move);
                window.removeEventListener('pointerup', up);
                setChatSaved({ open: true, w });
              };
              window.addEventListener('pointermove', move);
              window.addEventListener('pointerup', up);
            }}
          />
          <div className="min-w-0 flex-1">
            <ChatPanel timelineId={timelineId} onClose={() => setChatSaved({ ...chat, open: false })} />
          </div>
        </div>
      )}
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

function Transport({ scopes, toggleScopes }: { scopes: boolean; toggleScopes(): void }) {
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
      <button onClick={toggleScopes} title="Colour scopes: waveform, RGB parade, vectorscope, histogram" className={cx('ml-1 flex h-8 items-center gap-1 rounded-[7px] px-2 text-[12px]', scopes ? 'bg-raised text-gold' : 'text-ink-2 hover:bg-raised')} aria-label="Scopes">
        <Activity size={14} /> Scopes
      </button>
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
  const hasSel = useEdl((s) => s.selection.length > 0);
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
      <span className="mx-1 h-5 w-px bg-line" />
      <button title="Split at the playhead (C or Ctrl+B)" onClick={splitHere} className="grid h-8 w-8 place-items-center rounded-[7px] text-ink-2 hover:bg-raised" aria-label="Split">
        <Scissors size={15} />
      </button>
      <button
        title="Delete (Del) · Shift+Del closes the gap"
        onClick={() => {
          const sel = useEdl.getState().selection;
          if (sel.length) apply((x) => deleteClips(x, sel), 'Delete');
        }}
        disabled={!hasSel}
        className="grid h-8 w-8 place-items-center rounded-[7px] text-ink-2 hover:bg-raised disabled:opacity-30"
        aria-label="Delete"
      >
        <Trash2 size={15} />
      </button>
      <button title="Duplicate (Ctrl+D)" onClick={duplicateSel} disabled={!hasSel} className="grid h-8 w-8 place-items-center rounded-[7px] text-ink-2 hover:bg-raised disabled:opacity-30" aria-label="Duplicate">
        <Copy size={15} />
      </button>
      <button title="Keyframe every property of the selected clip at the playhead (K)" onClick={keyAll} disabled={!hasSel} className="grid h-8 w-8 place-items-center rounded-[7px] text-gold hover:bg-raised disabled:opacity-30" aria-label="Keyframe">
        <Diamond size={15} />
      </button>
      <button title="Add text at the playhead" onClick={addText} className="flex h-8 items-center gap-1 rounded-[7px] px-2 text-[12px] font-semibold text-ink-2 hover:bg-raised" aria-label="Add text">
        <TextCursorInput size={15} /> Text
      </button>
      <button title="Adjustment layer: colour everything underneath (from the playhead)" onClick={addAdjustLayer} className="flex h-8 items-center gap-1 rounded-[7px] px-2 text-[12px] font-semibold text-ink-2 hover:bg-raised" aria-label="Add adjustment layer">
        <SlidersHorizontal size={15} /> Adjust
      </button>
      <EffectsMenu />
      <GraphicsMenu />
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
