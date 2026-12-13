/**
 * Voice-overs: record from the microphone, or have Gemini read a text with one of its voices.
 * Both land in the project's media as Voice clips (and on the Voice track at the playhead, if asked).
 */
import { useEffect, useState } from 'react';
import { Mic, Sparkles, Square, X } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import type { Asset } from '@shared/types';
import { TTS_STYLES, TTS_VOICES } from '@shared/tts';
import { api } from '../../lib/api';
import { micDevices, useMic } from '../../lib/mic';
import { useRunJob } from '../../lib/useRunJob';
import { useEdl } from '../../lib/edlStore';
import { cx } from '../../ui';

const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

/** Record button with a level meter; the take is imported as a Voice clip. */
export function MicRecorder({ project, name, onSaved, compact }: { project: string | null; name: string; onSaved: (a: Asset) => void; compact?: boolean }) {
  const mic = useMic();
  const qc = useQueryClient();
  const [devs, setDevs] = useState<{ id: string; label: string }[]>([]);
  const [dev, setDev] = useState<string>(() => localStorage.getItem('ark.mic') ?? '');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (!compact) void micDevices().then(setDevs);
  }, [compact, mic.state]);
  const stop = async () => {
    const blob = await mic.stop();
    if (!blob) return;
    setSaving(true);
    try {
      const ext = blob.type.includes('ogg') ? 'ogg' : 'webm';
      const a = await api.uploadAsset(new File([blob], `${name.replace(/[\\/:*?"<>|]/g, '').slice(0, 60) || 'Voice'}.${ext}`, { type: blob.type }), 'voice', project);
      qc.invalidateQueries({ queryKey: ['assets'] });
      onSaved(a);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setSaving(false);
    }
  };
  const rec = mic.state === 'recording';
  return (
    <div className="space-y-1">
      <div className="flex items-center gap-1.5">
        <button
          onClick={() => (rec ? stop() : mic.start(dev || null))}
          disabled={mic.state === 'starting' || saving}
          className={cx('flex h-7 shrink-0 items-center gap-1.5 rounded-[6px] px-2.5 text-[12px] font-semibold', rec ? 'bg-rec text-white' : 'btn-dark')}
          data-testid="mic-record"
          title={rec ? 'Stop and keep it' : 'Record from the microphone'}
        >
          {rec ? <Square size={11} fill="currentColor" /> : <Mic size={13} />}
          {saving ? 'Saving…' : rec ? `Stop ${mmss(mic.secs)}` : compact ? 'Record' : 'Record voice'}
        </button>
        {rec && (
          <>
            <div className="h-2 min-w-[40px] flex-1 overflow-hidden rounded-full bg-black/40" title="Level">
              <div className={cx('h-full transition-[width] duration-75', mic.level > 0.9 ? 'bg-rec' : 'bg-payoff')} style={{ width: `${Math.min(100, Math.sqrt(mic.level) * 100)}%` }} />
            </div>
            <button onClick={mic.cancel} className="text-ink-3 hover:text-rec" title="Throw this take away">
              <X size={13} />
            </button>
          </>
        )}
        {!rec && !compact && devs.length > 1 && (
          <select
            value={dev}
            onChange={(e) => (setDev(e.target.value), localStorage.setItem('ark.mic', e.target.value))}
            className="field h-7 min-w-0 flex-1 px-1 text-[11px]"
            aria-label="Microphone"
          >
            <option value="">Default microphone</option>
            {devs.map((d) => (
              <option key={d.id} value={d.id}>
                {d.label}
              </option>
            ))}
          </select>
        )}
      </div>
      {(mic.error || err) && <p className="text-[11px] text-rec">{mic.error || err}</p>}
    </div>
  );
}

export const ttsPrefs = () => {
  try {
    return JSON.parse(localStorage.getItem('ark.tts') ?? '{}') as { voice?: string; style?: string };
  } catch {
    return {};
  }
};

/** Voice + reading style pickers (remembered). */
export function TtsVoicePicker({ voice, style, onChange }: { voice: string; style: string; onChange: (v: { voice: string; style: string }) => void }) {
  const set = (v: { voice: string; style: string }) => {
    localStorage.setItem('ark.tts', JSON.stringify(v));
    onChange(v);
  };
  return (
    <div className="flex gap-1">
      <select value={voice} onChange={(e) => set({ voice: e.target.value, style })} className="field h-7 min-w-0 flex-1 px-1 text-[11px]" aria-label="AI voice" data-testid="tts-voice">
        {TTS_VOICES.map((v) => (
          <option key={v.id} value={v.id}>
            {v.id} · {v.style}
          </option>
        ))}
      </select>
      <select value={TTS_STYLES.some((s) => s.id === style) ? style : 'hype'} onChange={(e) => set({ voice, style: e.target.value })} className="field h-7 min-w-0 flex-1 px-1 text-[11px]" aria-label="How it reads" data-testid="tts-style">
        {TTS_STYLES.map((s) => (
          <option key={s.id} value={s.id}>
            {s.label}
          </option>
        ))}
      </select>
    </div>
  );
}

/** Gemini reads a text; the result is a Voice clip. */
export function TtsMaker({ project, onSaved }: { project: string | null; onSaved: (a: Asset) => void }) {
  const [text, setText] = useState('');
  const [v, setV] = useState(() => ({ voice: ttsPrefs().voice ?? 'Puck', style: ttsPrefs().style ?? 'hype' }));
  const job = useRunJob<{ asset: Asset }>((r) => (onSaved(r.asset), setText('')), [['assets'], ['usage']]);
  return (
    <div className="space-y-1.5">
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => e.stopPropagation()}
        rows={3}
        placeholder="What it should say…"
        className="field w-full resize-y px-2 py-1.5 text-[12px]"
        data-testid="tts-text"
      />
      <TtsVoicePicker voice={v.voice} style={v.style} onChange={setV} />
      <button
        onClick={() => job.run(() => api.tts({ text: text.trim(), voice: v.voice, style: v.style, project }))}
        disabled={job.busy || !text.trim()}
        className="btn-gold flex h-7 w-full items-center justify-center gap-1.5 rounded-[6px] text-[12px] font-semibold disabled:opacity-50"
        data-testid="tts-go"
      >
        <Sparkles size={13} /> {job.busy ? `${job.step ?? 'Speaking'}…` : 'Read it out'}
      </button>
      {job.err && <p className="text-[11px] text-rec">{job.err}</p>}
    </div>
  );
}

/** The media bin's voice-over panel: record or generate, then (optionally) drop it at the playhead. */
export function VoicePanel({ project, onClose, onAdd }: { project: string | null; onClose: () => void; onAdd: (a: Asset) => string | null }) {
  const [tab, setTab] = useState<'mic' | 'tts'>('mic');
  const hasLive = useEdl((s) => !!s.live);
  const [place, setPlace] = useState(true);
  const [msg, setMsg] = useState<string | null>(null);
  const saved = (a: Asset) => {
    const err = place && hasLive ? onAdd(a) : null;
    setMsg(err ? `Saved to the media. ${err}` : place && hasLive ? `“${a.name}” is on the Voice track at the playhead.` : `“${a.name}” is in the media.`);
  };
  return (
    <div className="mx-2.5 mb-2 space-y-1.5 rounded-[8px] border border-line bg-panel-2 p-2" data-testid="voice-panel">
      <div className="flex items-center gap-1">
        {(
          [
            ['mic', 'Microphone'],
            ['tts', 'AI voice'],
          ] as const
        ).map(([k, l]) => (
          <button key={k} onClick={() => setTab(k)} className={cx('h-6 rounded-[5px] px-2 text-[11px] font-semibold', tab === k ? 'bg-raised text-gold' : 'text-ink-3 hover:text-ink')} data-testid={`voice-tab-${k}`}>
            {l}
          </button>
        ))}
        <span className="flex-1" />
        <button onClick={onClose} className="text-ink-3 hover:text-ink" title="Close">
          <X size={13} />
        </button>
      </div>
      {tab === 'mic' ? <MicRecorder project={project} name={`Voice ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`} onSaved={saved} /> : <TtsMaker project={project} onSaved={saved} />}
      {hasLive && (
        <label className="flex items-center gap-1.5 text-[11px] text-ink-3">
          <input type="checkbox" checked={place} onChange={(e) => setPlace(e.target.checked)} className="accent-gold" /> put it on the Voice track at the playhead
        </label>
      )}
      {msg && <p className="text-[11px] text-payoff">{msg}</p>}
    </div>
  );
}
