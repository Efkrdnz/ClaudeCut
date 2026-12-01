import { useEffect, useMemo, useRef, useState } from 'react';
import * as DM from '@radix-ui/react-dropdown-menu';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleHelp, Columns2, Grid2x2, LayoutPanelLeft, MoreHorizontal, Plus, Settings, Square, X } from 'lucide-react';
import type { CameraConfig, StudioSetup, Take } from '@shared/types';
import { COLOR_PROFILES, LOOKS, type ColorProfile, type LookPreset } from '@shared/audio';
import { api } from '../../lib/api';
import { useUi } from '../../lib/store';
import {
  addCamera,
  addMarker,
  initStudio,
  loadSetup,
  prompterChannel,
  recordingElapsed,
  removeCamera,
  runAutoChart,
  setPreviewCam,
  setProcessingDone,
  setSession,
  slate,
  startRecording,
  stopRecording,
  updateCamera,
  updateSetup,
  useStudio,
} from '../../lib/studio';
import { useJob } from '../../lib/useJob';
import { Button, cx, Select } from '../../ui';
import { openPrompterWindow } from '../teleprompter/Teleprompter';
import { Mixer } from './Mixer';
import { preflightLabel, usePreflight } from './usePreflight';

const LAYOUTS: { n: StudioSetup['layout']; icon: React.ReactNode; label: string }[] = [
  { n: 1, icon: <Square size={15} />, label: 'Single' },
  { n: 2, icon: <Columns2 size={15} />, label: 'Side by side' },
  { n: 4, icon: <Grid2x2 size={15} />, label: 'Quad' },
  { n: 5, icon: <LayoutPanelLeft size={15} />, label: 'Main + strip' },
];

export function StudioModule() {
  const s = useStudio();
  const [selectedCam, setSelectedCam] = useState(1);
  const [guides, setGuides] = useState(true);
  const [tips, setTips] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const items = usePreflight();
  const qc = useQueryClient();

  useEffect(() => {
    initStudio();
  }, []);

  const sessions = useQuery({ queryKey: ['sessions'], queryFn: api.sessions });
  const session = sessions.data?.find((x) => x.id === s.sessionId) ?? null;
  const takes = useQuery({ queryKey: ['takes', s.sessionId], queryFn: () => api.takes(s.sessionId!), enabled: !!s.sessionId });

  // Processing job → refresh takes
  const procJobId = s.processing?.jobId ?? null;
  const procJob = useMemo(() => (procJobId ? ({ id: procJobId, kind: 'take-process', status: 'running', step: 'Processing', progress: 0 } as const) : null), [procJobId]);
  const job = useJob(procJob, [
    ['takes', s.sessionId ?? ''],
    ['sessions'],
    ['timelines'],
  ]);
  useEffect(() => {
    if (job && job.status !== 'running' && s.processing) {
      qc.invalidateQueries({ queryKey: ['takes', s.sessionId] });
      api.takes(s.sessionId!).then((t) => setProcessingDone(t.find((x) => x.id === s.processing!.takeId) ?? null));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job?.status]);

  const fixes = items.filter((i) => i.level === 'fix');

  const toggleRecord = async () => {
    setErr(null);
    try {
      if (useStudio.getState().recording) return await stopRecording();
      if (fixes.length && !confirm(`${preflightLabel(items)}:\n\n${fixes.map((f) => '• ' + f.text).join('\n')}\n\nRecord anyway?`)) return;
      await startRecording();
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  // Shortcuts: R record/stop, S slate, K mark, P prompter. Ignored while typing.
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(t?.tagName) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (!rootRef.current?.contains(document.activeElement) && document.activeElement !== document.body) return;
      if (e.key === 'r' || e.key === 'R') toggleRecord();
      else if (e.key === 's' || e.key === 'S') slate();
      else if (e.key === 'k' || e.key === 'K') addMarker({ kind: 'mark', label: 'mark' });
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const openPrompter = () => {
    if (!session) return setErr('Pick a session first; the prompter loads its script.');
    openPrompterWindow(session.script_id);
    prompterChannel.postMessage({ type: 'load', scriptId: session.script_id });
  };

  const cams = s.setup.cameras;
  const shownCams =
    s.previewCam != null
      ? cams.filter((c) => c.cam === s.previewCam)
      : s.setup.layout === 1
        ? [cams.find((c) => c.cam === selectedCam) ?? cams[0]]
        : cams;
  const layout = s.previewCam != null ? 1 : s.setup.layout;

  return (
    <div ref={rootRef} tabIndex={-1} className="flex h-full gap-2 overflow-hidden p-2 outline-none">
      <div className="flex min-w-0 flex-1 flex-col gap-2 overflow-y-auto rounded-[10px] border border-line bg-panel-2 p-3">
        {/* Header */}
        <div className="flex items-center gap-2">
          <h3 className="text-[15px] font-semibold">Multiview</h3>
          <button onClick={() => setTips((t) => !t)} title="Shortcuts and tips" className="text-ink-3 hover:text-ink">
            <CircleHelp size={15} />
          </button>
          <div className="flex-1" />
          <Timecode />
        </div>

        {/* Session + record */}
        <div className="flex items-center gap-2">
          <Select className="min-w-0 flex-1" value={s.sessionId ?? ''} onChange={(e) => setSession(e.target.value || null)} aria-label="Session to film" disabled={!!s.recording}>
            <option value="">Pick a session to film…</option>
            {(sessions.data ?? []).map((x) => (
              <option key={x.id} value={x.id}>
                {x.name} · {x.takes ?? 0} take{x.takes === 1 ? '' : 's'}
              </option>
            ))}
          </Select>
          <button
            onClick={toggleRecord}
            disabled={!s.ready}
            className={cx(
              'flex h-9 min-w-[112px] items-center justify-center gap-2 rounded-[8px] px-3 text-[13px] font-bold',
              s.recording ? 'bg-rec text-white shadow-[0_0_0_3px_rgba(229,72,77,0.35)]' : 'btn-dark text-rec',
            )}
            title="Record / stop (R)"
          >
            <span className={cx('h-3 w-3 rounded-full bg-rec', s.recording && 'animate-pulse bg-white')} />
            {s.recording ? 'Stop' : 'Record'}
          </button>
        </div>

        {/* Layout tabs */}
        <div className="flex items-center gap-1.5">
          <span className="btn-gold flex h-8 items-center rounded-[7px] px-3 text-[12px]">Cameras</span>
          {LAYOUTS.map((l) => (
            <button
              key={l.n}
              title={l.label}
              onClick={() => {
                setPreviewCam(null);
                updateSetup((x) => ({ ...x, layout: l.n }));
              }}
              className={cx('grid h-8 w-9 place-items-center rounded-[7px]', layout === l.n && s.previewCam == null ? 'bg-raised text-gold ring-1 ring-gold/60' : 'btn-dark text-ink-2')}
            >
              {l.icon}
            </button>
          ))}
          <div className="flex-1" />
          <label className="flex items-center gap-1 text-[11px] text-ink-3">
            <input type="checkbox" checked={guides} onChange={(e) => setGuides(e.target.checked)} className="accent-[var(--color-gold)]" /> 9:16 guides
          </label>
        </div>

        {/* Tiles */}
        <div
          className={cx(
            'grid gap-2',
            layout === 1 && 'grid-cols-1',
            (layout === 2 || layout === 4) && 'grid-cols-2',
            layout === 5 && 'grid-cols-[2fr_1fr]',
          )}
        >
          {shownCams.map((c, i) => (
            <CameraTile
              key={c.cam}
              cfg={c}
              big={layout === 5 && i === 0}
              selected={selectedCam === c.cam}
              onSelect={() => setSelectedCam(c.cam)}
              guides={guides}
            />
          ))}
          {s.previewCam == null && cams.length < 4 && layout !== 1 && (
            <button
              onClick={addCamera}
              className="grid aspect-video place-items-center rounded-[8px] border border-dashed border-line bg-[repeating-linear-gradient(45deg,transparent_0_6px,rgba(255,255,255,0.025)_6px_12px)] text-ink-3 hover:text-ink"
            >
              <span className="flex flex-col items-center gap-1 text-[12px]">
                <Plus size={22} /> Add camera
              </span>
            </button>
          )}
        </div>

        {/* Preview / Prompter / Slate / preflight */}
        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={() => setPreviewCam(s.previewCam == null ? selectedCam : null)} variant={s.previewCam != null ? 'gold' : 'dark'}>
            Preview
          </Button>
          <Button onClick={openPrompter}>Prompter</Button>
          <Button onClick={slate} title="Flash + beep sync point (S)">
            Slate
          </Button>
          <PreflightBadge items={items} />
        </div>
        {err && <p className="text-[12px] text-rec">{err}</p>}
        {s.permissionError && <p className="text-[12px] text-rec">{s.permissionError}. Allow camera and microphone access for ARK VIDEO.</p>}

        <SetupRow />

        {tips && <Tips />}

        <RecordingStatus />
        {s.sessionId && <TakesList takes={takes.data ?? []} />}
      </div>
      <Mixer />
    </div>
  );
}

// ── Camera tile ──────────────────────────────────────────────────────────────
function CameraTile({ cfg, big, selected, onSelect, guides }: { cfg: CameraConfig; big: boolean; selected: boolean; onSelect(): void; guides: boolean }) {
  const rt = useStudio((s) => s.cams[cfg.cam]);
  const devices = useStudio((s) => s.videoDevices);
  const recording = useStudio((s) => !!s.recording);
  const slateAt = useStudio((s) => s.slateAt);
  const video = useRef<HTMLVideoElement>(null);
  const [flash, setFlash] = useState(false);

  useEffect(() => {
    if (video.current && video.current.srcObject !== (rt?.stream ?? null)) video.current.srcObject = rt?.stream ?? null;
  }, [rt?.stream]);

  useEffect(() => {
    if (!slateAt) return;
    setFlash(true);
    const t = setTimeout(() => setFlash(false), 350);
    return () => clearTimeout(t);
  }, [slateAt]);

  const c = cfg.correction;
  const e = c.exposure;
  const look = LOOKS[cfg.look]?.css ?? '';
  const filterId = `wb-cam-${cfg.cam}`;
  const corrected = !(c.r === 1 && c.g === 1 && c.b === 1 && c.exposure === 1);
  const currentDevice = rt?.stream?.getVideoTracks()[0]?.getSettings().deviceId ?? cfg.deviceId ?? '';

  return (
    <div
      onMouseDown={onSelect}
      className={cx('rounded-[9px] border-2 bg-panel p-1.5', recording ? 'border-rec' : selected ? 'border-gold/70' : 'border-line', big && 'row-span-3')}
    >
      <svg width="0" height="0" className="absolute">
        <filter id={filterId}>
          <feColorMatrix type="matrix" values={`${c.r * e} 0 0 0 0  0 ${c.g * e} 0 0 0  0 0 ${c.b * e} 0 0  0 0 0 1 0`} />
        </filter>
      </svg>
      <div className="relative aspect-video overflow-hidden rounded-[6px] bg-[#0a0c10]">
        <video
          ref={video}
          autoPlay
          muted
          playsInline
          className="h-full w-full object-cover"
          style={{ filter: [corrected && `url(#${filterId})`, look].filter(Boolean).join(' ') || undefined }}
        />
        {!rt?.stream && <div className="absolute inset-0 grid place-items-center text-[12px] text-ink-3">{rt?.error ?? 'Connecting…'}</div>}
        {guides && rt?.stream && (
          <div className="pointer-events-none absolute inset-y-0 left-1/2 aspect-[9/16] -translate-x-1/2 border-x border-white/40 shadow-[0_0_0_2000px_rgba(0,0,0,0.35)]" />
        )}
        {flash && <div className="absolute inset-0 grid place-items-center bg-white text-[18px] font-bold text-black">SLATE</div>}
        <span className="absolute bottom-1.5 left-1.5 rounded bg-black/60 px-1.5 py-0.5 text-[11px] font-semibold">
          {cfg.cam} - {cfg.label}
        </span>
        {rt?.width && (
          <span className="absolute right-1.5 top-1.5 rounded bg-black/60 px-1.5 py-0.5 font-mono text-[10px] text-ink-2">
            {rt.width}×{rt.height} · {rt.fps ? Math.round(rt.fps) : '?'}p
          </span>
        )}
        {recording && <span className="absolute left-1.5 top-1.5 rounded bg-rec px-1.5 py-0.5 text-[10px] font-bold">● REC</span>}
      </div>
      <div className="mt-1.5 space-y-1.5">
        <select
          value={currentDevice}
          onChange={(ev) => updateCamera(cfg.cam, { deviceId: ev.target.value || null })}
          disabled={recording}
          className="field h-8 w-full truncate px-2 text-[12px]"
          aria-label={`Camera ${cfg.cam} source`}
        >
          {devices.length === 0 && <option value="">No cameras found</option>}
          {devices.map((d) => (
            <option key={d.deviceId} value={d.deviceId}>
              {d.label || 'Camera'}
            </option>
          ))}
        </select>
        <div className="grid grid-cols-2 gap-1.5">
          <button
            onClick={() => video.current && runAutoChart(cfg.cam, video.current)}
            title="Auto white balance and exposure from the centre of the frame (hold a grey card or white sheet there)"
            className={cx('h-8 rounded-[7px] text-[12px] font-semibold', corrected ? 'btn-gold' : 'btn-dark')}
          >
            Auto chart
          </button>
          <select value={cfg.look} onChange={(ev) => updateCamera(cfg.cam, { look: ev.target.value as LookPreset })} className="field h-8 px-2 text-[12px]" aria-label="Look preset">
            {Object.entries(LOOKS).map(([k, v]) => (
              <option key={k} value={k}>
                {v.label}
              </option>
            ))}
          </select>
        </div>
        <div className="flex gap-1.5">
          <select
            value={cfg.profile}
            onChange={(ev) => updateCamera(cfg.cam, { profile: ev.target.value as ColorProfile })}
            className="field h-8 min-w-0 flex-1 px-2 text-[12px]"
            aria-label="Colour profile"
          >
            {Object.entries(COLOR_PROFILES).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
          <DM.Root>
            <DM.Trigger className="btn-dark grid h-8 w-8 place-items-center rounded-[7px] outline-none" title="Camera settings">
              <Settings size={14} />
            </DM.Trigger>
            <DM.Portal>
              <DM.Content align="end" className="z-50 min-w-[180px] rounded-[8px] border border-line bg-panel p-1 shadow-xl">
                <DM.Item
                  className="cursor-pointer rounded-[6px] px-2.5 py-1.5 text-[13px] outline-none data-[highlighted]:bg-raised"
                  onSelect={() => {
                    const n = prompt('Camera name', cfg.label);
                    if (n?.trim()) updateCamera(cfg.cam, { label: n.trim().slice(0, 30) });
                  }}
                >
                  Rename…
                </DM.Item>
                <DM.Item
                  className="cursor-pointer rounded-[6px] px-2.5 py-1.5 text-[13px] outline-none data-[highlighted]:bg-raised"
                  onSelect={() => updateCamera(cfg.cam, { correction: { r: 1, g: 1, b: 1, exposure: 1 } })}
                >
                  Reset Auto chart
                </DM.Item>
                <DM.Item className="cursor-pointer rounded-[6px] px-2.5 py-1.5 text-[13px] outline-none data-[highlighted]:bg-raised" onSelect={() => setPreviewCam(cfg.cam)}>
                  Preview this camera
                </DM.Item>
              </DM.Content>
            </DM.Portal>
          </DM.Root>
          <button
            onClick={() => removeCamera(cfg.cam)}
            disabled={recording || useStudio.getState().setup.cameras.length <= 1}
            className="btn-dark grid h-8 w-8 place-items-center rounded-[7px] disabled:opacity-40"
            title="Remove camera"
          >
            <X size={14} />
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Pieces ───────────────────────────────────────────────────────────────────
function Timecode() {
  const recording = useStudio((s) => !!s.recording);
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 100);
    return () => clearInterval(t);
  }, []);
  const p = (n: number) => String(Math.floor(n)).padStart(2, '0');
  let text: string;
  if (recording) {
    const e = recordingElapsed();
    text = `${p(e / 3600)}:${p((e / 60) % 60)}:${p(e % 60)}:${p((e % 1) * 30)}`;
  } else {
    const d = new Date();
    text = `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  }
  return (
    <span className={cx('font-mono text-[20px] font-semibold tabular-nums', recording ? 'text-rec' : 'text-gold')} title={recording ? 'Recording time' : 'Time of day'}>
      {text}
    </span>
  );
}

function PreflightBadge({ items }: { items: ReturnType<typeof usePreflight> }) {
  const fix = items.some((i) => i.level === 'fix');
  const any = items.length > 0;
  return (
    <DM.Root>
      <DM.Trigger
        className={cx(
          'flex h-9 items-center gap-2 rounded-[8px] border px-3 text-[12px] font-semibold outline-none',
          fix ? 'border-rec bg-rec/10 text-ink' : any ? 'border-gold/70 bg-gold/10 text-ink' : 'border-payoff/60 bg-payoff/10 text-payoff',
        )}
      >
        <span className={cx('h-2.5 w-2.5 rounded-full', fix ? 'bg-rec' : any ? 'bg-gold' : 'bg-payoff')} />
        {preflightLabel(items)}
      </DM.Trigger>
      <DM.Portal>
        <DM.Content align="start" sideOffset={6} className="z-50 w-[340px] space-y-1 rounded-[10px] border border-line bg-panel p-2.5 shadow-2xl">
          {items.length === 0 && <div className="text-[12px] text-payoff">Everything checks out.</div>}
          {items.map((i, k) => (
            <div key={k} className="flex gap-2 text-[12px] leading-snug">
              <span className={cx('mt-0.5 shrink-0 rounded px-1 text-[10px] font-bold', i.level === 'fix' ? 'bg-rec text-white' : 'bg-gold text-black')}>{i.level === 'fix' ? 'FIX' : 'CHECK'}</span>
              <span className="text-ink-2">{i.text}</span>
            </div>
          ))}
        </DM.Content>
      </DM.Portal>
    </DM.Root>
  );
}

function SetupRow() {
  const qc = useQueryClient();
  const setups = useQuery({ queryKey: ['setups'], queryFn: api.setups });
  const [pick, setPick] = useState('Last setup');
  const names = Object.keys(setups.data ?? {});
  const recording = useStudio((s) => !!s.recording);
  return (
    <div className="flex items-end gap-2">
      <label className="block flex-1 space-y-1">
        <span className="text-[12px] text-ink-3">Setup</span>
        <Select value={pick} onChange={(e) => setPick(e.target.value)}>
          {[...new Set(['Last setup', ...names])].map((n) => (
            <option key={n}>{n}</option>
          ))}
        </Select>
      </label>
      <Button disabled={!setups.data?.[pick] || recording} onClick={() => loadSetup(setups.data![pick])}>
        Load
      </Button>
      <DM.Root>
        <DM.Trigger asChild>
          <Button aria-label="Setup options">
            <MoreHorizontal size={15} />
          </Button>
        </DM.Trigger>
        <DM.Portal>
          <DM.Content align="end" className="z-50 min-w-[180px] rounded-[8px] border border-line bg-panel p-1 shadow-xl">
            <DM.Item
              className="cursor-pointer rounded-[6px] px-2.5 py-1.5 text-[13px] outline-none data-[highlighted]:bg-raised"
              onSelect={async () => {
                const n = prompt('Save current setup as', 'Desk, 2 cams');
                if (!n?.trim()) return;
                await api.saveSetup(n.trim(), useStudio.getState().setup);
                qc.invalidateQueries({ queryKey: ['setups'] });
                setPick(n.trim());
              }}
            >
              Save current as…
            </DM.Item>
            <DM.Item
              disabled={pick === 'Last setup'}
              className="cursor-pointer rounded-[6px] px-2.5 py-1.5 text-[13px] text-rec outline-none data-[disabled]:opacity-40 data-[highlighted]:bg-raised"
              onSelect={async () => {
                await api.deleteSetup(pick);
                qc.invalidateQueries({ queryKey: ['setups'] });
                setPick('Last setup');
              }}
            >
              Delete “{pick}”
            </DM.Item>
          </DM.Content>
        </DM.Portal>
      </DM.Root>
    </div>
  );
}

function RecordingStatus() {
  const r = useStudio((s) => s.recording);
  const processing = useStudio((s) => s.processing);
  const shot = useStudio((s) => s.prompterShot);
  if (r)
    return (
      <div className="rounded-[8px] border border-rec/50 bg-rec/10 px-3 py-2 text-[12px]">
        Recording · {(r.bytes / 1e6).toFixed(1)} MB saved · {r.markers.length} markers{shot ? ` · prompter on shot ${shot}` : ''}
        {r.uploadErrors > 0 && <span className="text-rec"> · {r.uploadErrors} chunk(s) failed to save</span>}
      </div>
    );
  if (processing) return <div className="rounded-[8px] border border-gold/50 bg-gold/10 px-3 py-2 text-[12px]">Processing the take (H.264 + studio sound)…</div>;
  return null;
}

function TakesList({ takes }: { takes: Take[] }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState<string | null>(null);
  const { selectTimeline, openModule } = useUi();
  if (!takes.length) return <p className="text-[12px] text-ink-3">No takes yet for this session.</p>;
  return (
    <div className="space-y-1.5">
      <div className="text-[13px] font-semibold">Takes</div>
      {takes.map((t) => (
        <div key={t.id} className="rounded-[8px] border border-line bg-panel p-2">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 whitespace-nowrap text-[12px]">
            <span className="font-semibold">Take {t.idx}</span>
            <span className="font-mono text-ink-3">{t.duration.toFixed(1)} s</span>
            <span className="truncate text-ink-3">
              {t.files.length} cam{t.files.length === 1 ? '' : 's'} · {t.markers.filter((m) => m.kind === 'shot').length} shot marks
            </span>
            <span
              className={cx(
                'rounded px-1.5 py-0.5 text-[10px] font-bold uppercase',
                t.status === 'ready' ? 'bg-payoff/20 text-payoff' : t.status === 'error' ? 'bg-rec/20 text-rec' : 'bg-gold/20 text-gold',
              )}
            >
              {t.status}
            </span>
            <div className="flex-1" />
            {t.status === 'ready' && (
              <button className="text-ink-2 hover:text-gold" onClick={() => setOpen(open === t.id ? null : t.id)}>
                {open === t.id ? 'Hide' : 'Play'}
              </button>
            )}
            {t.timeline_id && (
              <button
                className="text-ink-2 hover:text-gold"
                onClick={() => {
                  selectTimeline(t.timeline_id);
                  openModule('timeline', { besides: useUi.getState().focusedPane });
                }}
              >
                Timeline
              </button>
            )}
            <button
              className="text-ink-3 hover:text-rec"
              onClick={() => confirm(`Delete take ${t.idx} and its files?`) && api.deleteTake(t.id).then(() => qc.invalidateQueries({ queryKey: ['takes'] }))}
            >
              Delete
            </button>
          </div>
          {t.error && <p className="mt-1 text-[11px] text-rec">{t.error}</p>}
          {open === t.id && (
            <div className="mt-2 grid grid-cols-2 gap-2">
              {t.files.map((f) => (
                <div key={f.cam}>
                  <video src={f.mp4 ?? f.raw} controls className="aspect-video w-full rounded-[6px] bg-black" />
                  <div className="mt-0.5 truncate text-[11px] text-ink-3">{f.label}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

function Tips() {
  return (
    <div className="rounded-[8px] border border-line bg-panel p-3 text-[12px] leading-relaxed text-ink-2">
      <div className="mb-1 font-semibold text-ink">Shortcuts And Tips</div>
      <div>
        <b>R</b> record / stop · <b>S</b> slate (flash + beep sync point) · <b>K</b> drop a marker
      </div>
      <div>Prompter window: Space / B play-pause, ↑↓ speed, PageUp/PageDown or ←→ previous/next shot (foot pedals), M mirror, F full screen.</div>
      <div>The prompter starts with a 3-2-1 countdown when you press Record (turn off “follow REC” in the prompter to drive it yourself). Each shot it reaches is saved as a marker on the take, which AutoCut uses later.</div>
      <div>ATEM Mini: plug it in by USB; it appears as a webcam named “Blackmagic Design”. Pick it as a camera source to record the program feed.</div>
      <div>Auto chart: hold a grey card or white sheet in the centre of the frame and press it. Looks and Auto chart preview here and are applied at export; the recorded file stays untouched.</div>
    </div>
  );
}
