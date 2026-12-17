/**
 * Voice-overs: record from the microphone, or have an AI voice (Gemini, or Fish Audio incl. your own clone) read a text.
 * Both land in the project's media as Voice clips (and on the Voice track at the playhead, if asked).
 */
import { useEffect, useState } from 'react';
import { Mic, Play, Search, Sparkles, Square, Trash2, X } from 'lucide-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { Asset } from '@shared/types';
import { CLONE_SCRIPT, FISH_MODELS, TTS_STYLES, TTS_VOICES, fishIdOf, isFishVoice, type FishModel, type FishVoice } from '@shared/tts';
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
              <div
                className={cx('h-full transition-[width] duration-75', mic.level > 0.9 ? 'bg-rec' : 'bg-payoff')}
                style={{
                  width: `${Math.min(100, Math.sqrt(mic.level) * 100)}%`,
                }}
              />
            </div>
            <button onClick={mic.cancel} className="text-ink-3 hover:text-rec" title="Throw this take away">
              <X size={13} />
            </button>
          </>
        )}
        {!rec && !compact && devs.length > 1 && (
          <select value={dev} onChange={(e) => (setDev(e.target.value), localStorage.setItem('ark.mic', e.target.value))} className="field h-7 min-w-0 flex-1 px-1 text-[11px]" aria-label="Microphone">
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

export type TtsPrefs = {
  voice?: string;
  style?: string;
  fishModel?: FishModel;
};
export const ttsPrefs = (): TtsPrefs => {
  try {
    return JSON.parse(localStorage.getItem('ark.tts') ?? '{}') as TtsPrefs;
  } catch {
    return {};
  }
};
const savePrefs = (p: TtsPrefs) => localStorage.setItem('ark.tts', JSON.stringify({ ...ttsPrefs(), ...p }));

/** Fish voices used before, with their names (so the picker can show them without asking Fish). */
type KnownFish = { id: string; title: string; mine?: boolean };
const knownFish = (): KnownFish[] => {
  try {
    return JSON.parse(localStorage.getItem('ark.fishVoices') ?? '[]') as KnownFish[];
  } catch {
    return [];
  }
};
const rememberFish = (v: KnownFish) => localStorage.setItem('ark.fishVoices', JSON.stringify([v, ...knownFish().filter((k) => k.id !== v.id)].slice(0, 12)));
const forgetFish = (id: string) => localStorage.setItem('ark.fishVoices', JSON.stringify(knownFish().filter((k) => k.id !== id)));

/** Play a voice sample (one at a time). */
let sampleAudio: HTMLAudioElement | null = null;
function SampleButton({ url }: { url: string | null }) {
  if (!url) return null;
  return (
    <button
      onClick={() => {
        sampleAudio?.pause();
        sampleAudio = new Audio(url);
        void sampleAudio.play();
      }}
      className="shrink-0 text-ink-3 hover:text-gold"
      title="Play a sample"
    >
      <Play size={12} />
    </button>
  );
}

/** Voice + reading style pickers (remembered): Gemini's built-in voices or Fish Audio voices (incl. your clones). */
export function TtsVoicePicker({ voice, style, onChange, project = null }: { voice: string; style: string; onChange: (v: { voice: string; style: string }) => void; project?: string | null }) {
  const fish = isFishVoice(voice);
  const [browse, setBrowse] = useState(false);
  const [model, setModel] = useState<FishModel>(() => ttsPrefs().fishModel ?? 'auto');
  const [known, setKnown] = useState(knownFish);
  const set = (v: { voice: string; style: string }) => {
    savePrefs(v);
    onChange(v);
  };
  const useFish = (v: KnownFish) => {
    rememberFish(v);
    setKnown(knownFish());
    set({ voice: `fish:${v.id}`, style });
  };
  const ai = useQuery({ queryKey: ['ai'], queryFn: api.ai, staleTime: 60_000 });
  const fishKey = ai.data ? ai.data.fish.key !== 'missing' : true;
  const mine = useQuery({
    queryKey: ['fish-voices', 'mine'],
    queryFn: () => api.fishVoices({ mine: true }),
    enabled: fish && fishKey,
    staleTime: 60_000,
  });
  const options: KnownFish[] = [
    ...(mine.data?.voices ?? []).map((v) => ({
      id: v.id,
      title: v.title,
      mine: true,
    })),
    ...known.filter((k) => !mine.data?.voices.some((m) => m.id === k.id)),
  ];
  const cur = fish ? fishIdOf(voice) : '';
  if (fish && cur && !options.some((o) => o.id === cur)) options.unshift({ id: cur, title: `Voice ${cur.slice(0, 8)}…` });
  const styleSel = (
    <select
      value={TTS_STYLES.some((s) => s.id === style) ? style : 'hype'}
      onChange={(e) => set({ voice, style: e.target.value })}
      className="field h-7 min-w-0 flex-1 px-1 text-[11px]"
      aria-label="How it reads"
      data-testid="tts-style"
      title={fish ? 'With Fish voices the style sets the pace; the voice itself carries the tone.' : undefined}
    >
      {TTS_STYLES.map((s) => (
        <option key={s.id} value={s.id}>
          {s.label}
        </option>
      ))}
    </select>
  );
  return (
    <div className="space-y-1">
      <div className="flex items-center gap-1 text-[11px]" role="tablist" aria-label="Voice provider">
        {(
          [
            ['gemini', 'Gemini'],
            ['fish', 'Fish Audio'],
          ] as const
        ).map(([k, l]) => (
          <button
            key={k}
            onClick={() => {
              if (k === 'gemini' && fish) set({ voice: 'Puck', style });
              if (k === 'fish' && !fish) {
                const first = options[0] ?? knownFish()[0];
                if (first) useFish(first);
                else (setBrowse(true), set({ voice: 'fish:', style }));
              }
            }}
            className={cx('h-6 rounded-[5px] px-2 font-semibold', (k === 'fish') === fish ? 'bg-raised text-gold' : 'text-ink-3 hover:text-ink')}
            data-testid={`tts-provider-${k}`}
          >
            {l}
          </button>
        ))}
      </div>
      <div className="flex gap-1">
        {fish ? (
          <>
            <select
              value={cur}
              onChange={(e) => useFish(options.find((o) => o.id === e.target.value)!)}
              className="field h-7 min-w-0 flex-1 px-1 text-[11px]"
              aria-label="Fish Audio voice"
              data-testid="tts-fish-voice"
            >
              {!cur && <option value="">Pick a voice…</option>}
              {options.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.mine ? '★ ' : ''}
                  {o.title}
                </option>
              ))}
            </select>
            <button
              onClick={() => setBrowse((b) => !b)}
              className={cx('btn-dark flex h-7 shrink-0 items-center gap-1 rounded-[6px] px-2 text-[11px]', browse && 'text-gold')}
              data-testid="tts-fish-browse"
              title="Find voices, paste a link, or clone your own"
            >
              <Search size={12} /> Voices
            </button>
          </>
        ) : (
          <select value={voice} onChange={(e) => set({ voice: e.target.value, style })} className="field h-7 min-w-0 flex-1 px-1 text-[11px]" aria-label="AI voice" data-testid="tts-voice">
            {TTS_VOICES.map((v) => (
              <option key={v.id} value={v.id}>
                {v.id} · {v.style}
              </option>
            ))}
          </select>
        )}
        {!fish && styleSel}
      </div>
      {fish && !fishKey && <p className="text-[11px] text-rec">Add your Fish Audio API key in Connections → AI connections first.</p>}
      {fish && (
        <div className="flex gap-1">
          {styleSel}
          <select
            value={model}
            onChange={(e) => (setModel(e.target.value as FishModel), savePrefs({ fishModel: e.target.value as FishModel }))}
            className="field h-7 min-w-0 flex-1 px-1 text-[11px]"
            aria-label="Fish Audio model"
            title="Fish model. Best available uses S3 Pro, or the free S3 Pro Free when your account has no API credit."
            data-testid="tts-fish-model"
          >
            {FISH_MODELS.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        </div>
      )}
      {fish && browse && fishKey && (
        <FishBrowser
          project={project}
          current={cur}
          onPick={(v) => (useFish(v), setBrowse(false))}
          onDeleted={(id) => {
            forgetFish(id);
            setKnown(knownFish());
            if (id === cur) set({ voice: 'Puck', style });
          }}
        />
      )}
    </div>
  );
}

/** Find a Fish voice: your own voices, search the public library, paste a link, or clone your voice. */
function FishBrowser({ project, current, onPick, onDeleted }: { project: string | null; current: string; onPick: (v: KnownFish) => void; onDeleted: (id: string) => void }) {
  const qc = useQueryClient();
  const [tab, setTab] = useState<'mine' | 'search' | 'clone'>('mine');
  const [q, setQ] = useState('');
  const [term, setTerm] = useState('');
  const [link, setLink] = useState('');
  const [linkErr, setLinkErr] = useState<string | null>(null);
  const mine = useQuery({
    queryKey: ['fish-voices', 'mine'],
    queryFn: () => api.fishVoices({ mine: true }),
  });
  const found = useQuery({
    queryKey: ['fish-voices', 'search', term],
    queryFn: () => api.fishVoices({ q: term }),
    enabled: tab === 'search',
  });
  const list = tab === 'mine' ? mine : found;
  const pasteLink = async () => {
    setLinkErr(null);
    try {
      const { voice } = await api.fishVoice(link.trim());
      setLink('');
      onPick({ id: voice.id, title: voice.title, mine: voice.mine });
    } catch (e) {
      setLinkErr((e as Error).message);
    }
  };
  const del = async (v: FishVoice) => {
    if (!confirm(`Delete “${v.title}” from your Fish Audio account? This can’t be undone.`)) return;
    await api.fishDelete(v.id);
    onDeleted(v.id);
    qc.invalidateQueries({ queryKey: ['fish-voices'] });
  };
  return (
    <div className="space-y-1.5 rounded-[6px] border border-line bg-black/20 p-1.5" data-testid="fish-browser">
      <div className="flex gap-1 text-[11px]">
        {(
          [
            ['mine', 'My voices'],
            ['search', 'Library'],
            ['clone', 'Clone voice'],
          ] as const
        ).map(([k, l]) => (
          <button
            key={k}
            onClick={() => setTab(k)}
            className={cx('h-6 whitespace-nowrap rounded-[5px] px-1.5 font-semibold', tab === k ? 'bg-raised text-gold' : 'text-ink-3 hover:text-ink')}
            data-testid={`fish-tab-${k}`}
          >
            {l}
          </button>
        ))}
      </div>
      {tab === 'clone' ? (
        <FishCloner project={project} onCloned={(v) => (qc.invalidateQueries({ queryKey: ['fish-voices'] }), onPick({ id: v.id, title: v.title, mine: true }))} />
      ) : (
        <>
          {tab === 'search' && (
            <form onSubmit={(e) => (e.preventDefault(), setTerm(q.trim()))} className="flex gap-1">
              <input
                value={q}
                onChange={(e) => setQ(e.target.value)}
                onKeyDown={(e) => e.stopPropagation()}
                placeholder="Search voices: narrator, deep, energetic…"
                className="field h-7 min-w-0 flex-1 px-2 text-[11px]"
                data-testid="fish-search"
              />
              <button className="btn-dark h-7 rounded-[6px] px-2 text-[11px]">Search</button>
            </form>
          )}
          <div className="max-h-48 space-y-0.5 overflow-y-auto">
            {list.isLoading && <p className="px-1 text-[11px] text-ink-3">Loading…</p>}
            {list.error && <p className="px-1 text-[11px] text-rec">{(list.error as Error).message}</p>}
            {list.data?.voices.length === 0 && <p className="px-1 text-[11px] text-ink-3">{tab === 'mine' ? 'No voices on your account yet. Clone yours in “Clone my voice”.' : 'Nothing found.'}</p>}
            {list.data?.voices.map((v) => (
              <div key={v.id} className={cx('flex items-center gap-1.5 rounded-[5px] px-1.5 py-1 text-[11px] hover:bg-raised', v.id === current && 'bg-raised')} data-testid="fish-voice-row">
                <SampleButton url={v.sample} />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-semibold text-ink">{v.title}</div>
                  <div className="truncate text-[10px] text-ink-3">
                    {[v.languages.join(', '), v.state && v.state !== 'trained' ? v.state : '', v.tags.slice(0, 3).join(' · ')].filter(Boolean).join(' · ')}
                  </div>
                </div>
                {v.mine && (
                  <button onClick={() => del(v)} className="text-ink-3 hover:text-rec" title="Delete this voice from your Fish account">
                    <Trash2 size={11} />
                  </button>
                )}
                <button
                  onClick={() => onPick({ id: v.id, title: v.title, mine: v.mine })}
                  disabled={v.state === 'failed'}
                  className="btn-dark h-6 rounded-[5px] px-2 font-semibold disabled:opacity-40"
                >
                  {v.id === current ? 'In use' : 'Use'}
                </button>
              </div>
            ))}
          </div>
          <div className="flex gap-1">
            <input
              value={link}
              onChange={(e) => setLink(e.target.value)}
              onKeyDown={(e) => e.stopPropagation()}
              placeholder="…or paste a fish.audio voice link"
              className="field h-7 min-w-0 flex-1 px-2 text-[11px]"
              data-testid="fish-link"
            />
            <button onClick={pasteLink} disabled={!link.trim()} className="btn-dark h-7 rounded-[6px] px-2 text-[11px] disabled:opacity-40">
              Use
            </button>
          </div>
          {linkErr && <p className="text-[11px] text-rec">{linkErr}</p>}
        </>
      )}
    </div>
  );
}

/** Clone your own voice on Fish Audio from a recording (read the script) or voice clips already in the media. */
function FishCloner({ project, onCloned }: { project: string | null; onCloned: (v: FishVoice) => void }) {
  const [title, setTitle] = useState('My voice');
  const [takes, setTakes] = useState<Asset[]>([]);
  const [picked, setPicked] = useState<string>('');
  const [consent, setConsent] = useState(false);
  const media = useQuery({
    queryKey: ['assets', 'voice', project],
    queryFn: () => api.assets('voice', project),
  });
  const job = useRunJob<{ voice: FishVoice }>((r) => onCloned(r.voice), [['fish-voices']]);
  const mediaPick = media.data?.find((a) => a.id === picked);
  const sources = [...takes, ...(mediaPick && !takes.some((t) => t.id === mediaPick.id) ? [mediaPick] : [])];
  const recorded = takes.length > 0;
  return (
    <div className="space-y-1.5 text-[11px]" data-testid="fish-cloner">
      <p className="text-ink-3">Record yourself reading this out loud, naturally, like you’d talk in a video (about 40 s, quiet room). Fish learns your voice from it in under a minute.</p>
      <p className="max-h-24 overflow-y-auto rounded-[5px] bg-black/30 p-1.5 leading-snug text-ink-2">{CLONE_SCRIPT}</p>
      <MicRecorder project={project} name="Voice clone sample" compact onSaved={(a) => setTakes((t) => [...t, a])} />
      {takes.length > 0 && (
        <p className="text-payoff">
          {takes.length} recording{takes.length > 1 ? 's' : ''} ready ({takes.map((t) => `${(t.duration ?? 0).toFixed(0)} s`).join(', ')})
          <button onClick={() => setTakes([])} className="ml-1.5 text-ink-3 underline hover:text-rec">
            clear
          </button>
        </p>
      )}
      {!!media.data?.length && (
        <select
          value={picked}
          onChange={(e) => setPicked(e.target.value)}
          className="field h-7 w-full px-1 text-[11px]"
          aria-label="Use a voice recording from the media"
          data-testid="fish-clone-media"
        >
          <option value="">…or use a voice recording from the media</option>
          {media.data.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name} ({(a.duration ?? 0).toFixed(0)} s)
            </option>
          ))}
        </select>
      )}
      <input
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={(e) => e.stopPropagation()}
        placeholder="Name for the voice"
        className="field h-7 w-full px-2 text-[11px]"
        aria-label="Voice name"
        data-testid="fish-clone-name"
      />
      <label className="flex items-start gap-1.5 text-ink-2">
        <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-0.5 accent-gold" data-testid="fish-clone-consent" />
        <span>This is my own voice, or I have the speaker’s permission to clone it. It’s saved privately to my Fish Audio account.</span>
      </label>
      <button
        onClick={() =>
          job.run(() =>
            api.fishClone({
              title: title.trim(),
              assetIds: sources.map((a) => a.id),
              texts: recorded && !mediaPick ? sources.map(() => CLONE_SCRIPT) : undefined,
            }),
          )
        }
        disabled={job.busy || !consent || !title.trim() || sources.length === 0}
        className="btn-gold flex h-7 w-full items-center justify-center gap-1.5 rounded-[6px] font-semibold disabled:opacity-50"
        data-testid="fish-clone-go"
      >
        <Sparkles size={12} /> {job.busy ? `${job.step ?? 'Cloning'}…` : 'Clone my voice'}
      </button>
      {sources.reduce((t, a) => t + (a.duration ?? 0), 0) > 0 && sources.reduce((t, a) => t + (a.duration ?? 0), 0) < 10 && (
        <p className="text-gold">That’s short: 30–60 s of speech gives a much closer clone.</p>
      )}
      {job.err && <p className="text-rec">{job.err}</p>}
    </div>
  );
}

/** Gemini reads a text; the result is a Voice clip. */
export function TtsMaker({ project, onSaved }: { project: string | null; onSaved: (a: Asset) => void }) {
  const [text, setText] = useState('');
  const [v, setV] = useState(() => ({
    voice: ttsPrefs().voice ?? 'Puck',
    style: ttsPrefs().style ?? 'hype',
  }));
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
      <TtsVoicePicker voice={v.voice} style={v.style} onChange={setV} project={project} />
      <button
        onClick={() =>
          job.run(() =>
            api.tts({
              text: text.trim(),
              voice: v.voice,
              style: v.style,
              fishModel: ttsPrefs().fishModel,
              project,
            }),
          )
        }
        disabled={job.busy || !text.trim() || v.voice === 'fish:'}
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
          <button
            key={k}
            onClick={() => setTab(k)}
            className={cx('h-6 rounded-[5px] px-2 text-[11px] font-semibold', tab === k ? 'bg-raised text-gold' : 'text-ink-3 hover:text-ink')}
            data-testid={`voice-tab-${k}`}
          >
            {l}
          </button>
        ))}
        <span className="flex-1" />
        <button onClick={onClose} className="text-ink-3 hover:text-ink" title="Close">
          <X size={13} />
        </button>
      </div>
      {tab === 'mic' ? (
        <MicRecorder project={project} name={`Voice ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`} onSaved={saved} />
      ) : (
        <TtsMaker project={project} onSaved={saved} />
      )}
      {hasLive && (
        <label className="flex items-center gap-1.5 text-[11px] text-ink-3">
          <input type="checkbox" checked={place} onChange={(e) => setPlace(e.target.checked)} className="accent-gold" /> put it on the Voice track at the playhead
        </label>
      )}
      {msg && <p className="text-[11px] text-payoff">{msg}</p>}
    </div>
  );
}
