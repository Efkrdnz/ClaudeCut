import { useEffect, useMemo, useRef, useState } from 'react';
import * as D from '@radix-ui/react-dialog';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, KeyRound, Pause, Play, RefreshCw, Search, Sparkles, UserRound } from 'lucide-react';
import { api, type HgAvatar, type HgDefaults, type HgVoice } from '../../lib/api';
import { useUi } from '../../lib/store';
import { Button, cx, Empty, Select } from '../../ui';

/** Connection card: status, credits, key entry. Used in Add Connection and the Avatar page. */
export function HeyGenConnection({ compact = false }: { compact?: boolean }) {
  const qc = useQueryClient();
  const st = useQuery({ queryKey: ['heygen-status'], queryFn: api.heygenStatus });
  const [key, setKey] = useState('');
  const save = useMutation({
    mutationFn: () => api.saveSecret('HEYGEN_API_KEY', key),
    onSuccess: () => {
      setKey('');
      qc.invalidateQueries({ queryKey: ['heygen-status'] });
      qc.invalidateQueries({ queryKey: ['heygen-avatars'] });
      qc.invalidateQueries({ queryKey: ['heygen-voices'] });
    },
  });
  const remove = useMutation({
    mutationFn: () => api.deleteSecret('HEYGEN_API_KEY'),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['heygen-status'] }),
  });
  const s = st.data;
  return (
    <div className={cx('rounded-[8px] border border-line bg-panel-2', compact ? 'p-3' : 'p-3.5')}>
      <div className="flex items-center gap-2">
        <span className="grid h-7 w-7 place-items-center rounded-[6px] bg-[#7559ff] text-[11px] font-black text-white">HG</span>
        <div className="flex-1">
          <div className="font-semibold">HeyGen</div>
          <div className="text-[11px] text-ink-3">Generate the reel with your avatar instead of filming it</div>
        </div>
        {s?.connected ? (
          <span className="rounded-full bg-payoff/15 px-2 py-0.5 text-[11px] font-semibold text-payoff">
            Connected{s.quota != null ? ` · ${Math.floor(s.quota / 60)} credits` : ''}
          </span>
        ) : (
          <span className="rounded-full bg-raised px-2 py-0.5 text-[11px] text-ink-3">Not connected</span>
        )}
      </div>
      {s?.error && <p className="mt-2 text-[12px] text-rec">{s.error}</p>}
      {s && s.source !== 'env' && (
        <div className="mt-2.5 space-y-1.5">
          {s.canStore ? (
            <form
              className="flex gap-1.5"
              onSubmit={(e) => {
                e.preventDefault();
                if (key.trim()) save.mutate();
              }}
            >
              <div className="field flex h-9 flex-1 items-center gap-2 px-2.5">
                <KeyRound size={14} className="text-ink-3" />
                <input
                  type="password"
                  value={key}
                  onChange={(e) => setKey(e.target.value)}
                  placeholder={s.source === 'stored' ? 'Replace saved API key…' : 'Paste your HeyGen API key'}
                  className="h-full flex-1 bg-transparent text-[13px] outline-none"
                  autoComplete="off"
                />
              </div>
              <Button type="submit" variant="gold" disabled={!key.trim() || save.isPending}>
                {save.isPending ? 'Saving…' : 'Connect'}
              </Button>
              {s.source === 'stored' && (
                <Button type="button" variant="ghost" onClick={() => remove.mutate()}>
                  Disconnect
                </Button>
              )}
            </form>
          ) : (
            <p className="text-[12px] text-ink-3">
              Running as a dev server, so keys can’t be saved to the OS keychain from here. Put <code className="text-ink-2">HEYGEN_API_KEY=…</code> in <code>.env</code> and restart.
            </p>
          )}
          {save.error && <p className="text-[12px] text-rec">{(save.error as Error).message}</p>}
          <p className="text-[11px] text-ink-3">
            Find it in HeyGen → Settings → API (on the HeyGen website). It’s stored encrypted with your Windows account (DPAPI) and only sent to api.heygen.com.
          </p>
        </div>
      )}
      {s?.source === 'env' && <p className="mt-2 text-[11px] text-ink-3">Using HEYGEN_API_KEY from .env.</p>}
    </div>
  );
}

function useHeygenData(enabled: boolean) {
  const avatars = useQuery({ queryKey: ['heygen-avatars'], queryFn: () => api.heygenAvatars(), enabled, staleTime: 10 * 60_000 });
  const voices = useQuery({ queryKey: ['heygen-voices'], queryFn: () => api.heygenVoices(), enabled, staleTime: 10 * 60_000 });
  const defaults = useQuery({ queryKey: ['heygen-defaults'], queryFn: api.heygenDefaults, enabled });
  return { avatars, voices, defaults };
}

export function AvatarPicker({ avatars, value, onChange }: { avatars: HgAvatar[]; value: string; onChange(id: string): void }) {
  const [q, setQ] = useState('');
  // Start on "Mine" only when the account has photo avatars (digital twins aren't flagged by the API).
  const [mine, setMine] = useState(() => avatars.some((a) => a.kind === 'talking_photo'));
  const list = avatars.filter((a) => (!mine || a.kind === 'talking_photo' || /twin|my |custom/i.test(a.name)) && a.name.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="space-y-1.5">
      <div className="flex gap-1.5">
        <div className="field flex h-8 flex-1 items-center gap-2 px-2">
          <Search size={13} className="text-ink-3" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search avatars" className="h-full flex-1 bg-transparent text-[12px] outline-none" />
        </div>
        <button onClick={() => setMine(!mine)} className={cx('h-8 rounded-[7px] px-2.5 text-[11px] font-semibold', mine ? 'btn-gold' : 'btn-dark')} title="Your photo avatars and digital twins">
          {mine ? 'Mine' : 'All'}
        </button>
      </div>
      <div className="grid max-h-[260px] grid-cols-4 gap-1.5 overflow-y-auto pr-1">
        {list.slice(0, 120).map((a) => (
          <button
            key={a.id}
            onClick={() => onChange(a.id)}
            title={`${a.name} (${a.kind === 'talking_photo' ? 'photo avatar' : 'avatar'})`}
            className={cx('overflow-hidden rounded-[7px] border-2 bg-panel text-left', value === a.id ? 'border-gold' : 'border-transparent hover:border-line')}
          >
            {a.previewImage ? (
              <img src={a.previewImage} alt="" className="aspect-square w-full object-cover" loading="lazy" referrerPolicy="no-referrer" />
            ) : (
              <div className="grid aspect-square w-full place-items-center text-ink-3">
                <UserRound size={22} />
              </div>
            )}
            <div className="truncate px-1 py-0.5 text-[10px]">{a.name}</div>
          </button>
        ))}
        {!list.length && <p className="col-span-4 p-2 text-[12px] text-ink-3">{mine ? 'No avatars of your own. Switch to “All”, or make a digital twin in HeyGen.' : 'Nothing matches.'}</p>}
      </div>
    </div>
  );
}

export function VoicePicker({ voices, value, onChange }: { voices: HgVoice[]; value: string; onChange(id: string): void }) {
  const langs = useMemo(() => [...new Set(voices.map((v) => v.language).filter(Boolean))].sort(), [voices]);
  const cur = voices.find((v) => v.id === value);
  const [lang, setLang] = useState(cur?.language ?? (langs.includes('English') ? 'English' : langs[0] ?? ''));
  const audio = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState<string | null>(null);
  useEffect(() => () => audio.current?.pause(), []);
  const list = voices.filter((v) => !lang || v.language === lang);
  const play = (v: HgVoice) => {
    audio.current?.pause();
    if (playing === v.id || !v.preview) return setPlaying(null);
    audio.current = new Audio(v.preview);
    audio.current.onended = () => setPlaying(null);
    audio.current.play().catch(() => setPlaying(null));
    setPlaying(v.id);
  };
  return (
    <div className="space-y-1.5">
      <Select value={lang} onChange={(e) => setLang(e.target.value)} aria-label="Voice language">
        <option value="">All languages</option>
        {langs.map((l) => (
          <option key={l}>{l}</option>
        ))}
      </Select>
      <div className="max-h-[180px] space-y-1 overflow-y-auto pr-1">
        {list.slice(0, 200).map((v) => (
          <div key={v.id} className={cx('flex items-center gap-2 rounded-[6px] border px-2 py-1', value === v.id ? 'border-gold bg-gold/10' : 'border-transparent bg-panel')}>
            <button onClick={() => play(v)} disabled={!v.preview} className="grid h-6 w-6 place-items-center rounded-full bg-raised text-ink-2 disabled:opacity-30" title="Preview">
              {playing === v.id ? <Pause size={11} /> : <Play size={11} />}
            </button>
            <button onClick={() => onChange(v.id)} className="min-w-0 flex-1 truncate text-left text-[12px]">
              {v.name} <span className="text-ink-3">· {v.language}{v.gender ? ` · ${v.gender}` : ''}</span>
            </button>
            {value === v.id && <Check size={13} className="text-gold" />}
          </div>
        ))}
      </div>
    </div>
  );
}

/** AI Tools → Avatar: connect, browse avatars/voices, set the brand's default. */
export function AvatarModule() {
  const st = useQuery({ queryKey: ['heygen-status'], queryFn: api.heygenStatus });
  const connected = !!st.data?.connected;
  const { avatars, voices, defaults } = useHeygenData(connected);
  const { brandId } = useUi();
  const qc = useQueryClient();
  const brandKey = brandId ?? '_';
  const cur = defaults.data?.[brandKey] ?? defaults.data?._;
  const [d, setD] = useState<HgDefaults>({ avatar_id: '', voice_id: '', speed: 1, background: '#1b1f24' });
  useEffect(() => {
    if (cur) setD(cur);
  }, [cur?.avatar_id, cur?.voice_id]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = useMutation({ mutationFn: () => api.saveHeygenDefaults(brandKey, d), onSuccess: () => qc.invalidateQueries({ queryKey: ['heygen-defaults'] }) });

  return (
    <div className="h-full space-y-3 overflow-y-auto p-3">
      <HeyGenConnection />
      {connected && (
        <>
          <div className="flex items-center justify-between">
            <div className="text-[13px] font-semibold">Default avatar {brandId ? 'for this brand' : '(no brand)'}</div>
            <Button
              size="sm"
              onClick={async () => {
                await Promise.all([api.heygenAvatars(true), api.heygenVoices(true)]);
                qc.invalidateQueries({ queryKey: ['heygen-avatars'] });
                qc.invalidateQueries({ queryKey: ['heygen-voices'] });
              }}
            >
              <RefreshCw size={12} /> Refresh
            </Button>
          </div>
          {avatars.error && <p className="text-[12px] text-rec">{(avatars.error as Error).message}</p>}
          <AvatarPicker avatars={avatars.data ?? []} value={d.avatar_id} onChange={(id) => setD({ ...d, avatar_id: id })} />
          <div className="text-[13px] font-semibold">Voice</div>
          <VoicePicker voices={voices.data ?? []} value={d.voice_id} onChange={(id) => setD({ ...d, voice_id: id })} />
          <SpeedBg d={d} setD={setD} />
          <Button variant="gold" disabled={!d.avatar_id || !d.voice_id || save.isPending} onClick={() => save.mutate()}>
            <Check size={14} /> {save.isSuccess ? 'Saved' : 'Save as default'}
          </Button>
          <p className="text-[11px] leading-relaxed text-ink-3">
            Tip: a digital twin filmed vertically gives the best 9:16 result. Photo avatars made from landscape photos get letterboxed or cropped.
          </p>
        </>
      )}
    </div>
  );
}

function SpeedBg({ d, setD }: { d: HgDefaults; setD(d: HgDefaults): void }) {
  return (
    <div className="grid grid-cols-2 gap-2">
      <label className="block space-y-1 text-[12px] text-ink-2">
        Speed {d.speed.toFixed(2)}×
        <input type="range" min={0.8} max={1.3} step={0.05} value={d.speed} onChange={(e) => setD({ ...d, speed: Number(e.target.value) })} className="w-full accent-[var(--color-gold)]" />
      </label>
      <label className="block space-y-1 text-[12px] text-ink-2">
        Background
        <div className="field flex h-8 items-center gap-2 px-1.5">
          <input type="color" value={d.background} onChange={(e) => setD({ ...d, background: e.target.value })} className="h-6 w-8 bg-transparent" />
          <span className="font-mono text-[11px]">{d.background}</span>
        </div>
      </label>
    </div>
  );
}

/** Film Queue → Generate with HeyGen. Always confirms before spending credits. */
export function HeyGenGenerateDialog({ open, onOpenChange, sessionId, sessionName, brandId }: { open: boolean; onOpenChange(o: boolean): void; sessionId: string; sessionName: string; brandId: string | null }) {
  const qc = useQueryClient();
  const st = useQuery({ queryKey: ['heygen-status'], queryFn: api.heygenStatus, enabled: open });
  const connected = !!st.data?.connected;
  const { avatars, voices, defaults } = useHeygenData(open && connected);
  const session = useQuery({ queryKey: ['session', sessionId], queryFn: () => api.session(sessionId), enabled: open });
  const script = useQuery({ queryKey: ['script', session.data?.script_id], queryFn: () => api.script(session.data!.script_id), enabled: open && !!session.data });
  const [d, setD] = useState<HgDefaults>({ avatar_id: '', voice_id: '', speed: 1, background: '#1b1f24' });
  const [ok, setOk] = useState(false);
  useEffect(() => {
    if (!open) return;
    const def = defaults.data?.[brandId ?? '_'] ?? defaults.data?._;
    if (def) setD(def);
    setOk(false);
  }, [open, defaults.data, brandId]);
  const gen = useMutation({
    mutationFn: () => api.heygenGenerate({ session_id: sessionId, ...d }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['takes'] });
      qc.invalidateQueries({ queryKey: ['sessions'] });
      onOpenChange(false);
    },
  });
  const words = script.data ? script.data.body.split(/\r?\n/).filter((l) => !/^\s*(##|>)/.test(l)).join(' ').split(/\s+/).filter(Boolean).length : 0;
  const estSec = Math.round((words / 2.6) * (1 / d.speed));
  const quotaMin = st.data?.quota != null ? Math.floor(st.data.quota / 60) : null;

  return (
    <D.Root open={open} onOpenChange={onOpenChange}>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-50 bg-black/60" />
        <D.Content className="fixed left-1/2 top-1/2 z-50 max-h-[90vh] w-[620px] max-w-[94vw] -translate-x-1/2 -translate-y-1/2 space-y-3 overflow-y-auto rounded-[12px] border border-line bg-panel p-5 shadow-2xl">
          <D.Title className="flex items-center gap-2 text-[16px] font-semibold">
            <Sparkles size={16} className="text-gold" /> Generate “{sessionName}” with HeyGen
          </D.Title>
          <D.Description className="text-[12px] text-ink-3">
            HeyGen speaks the script with your avatar (silent b-roll shots become pauses). The finished video lands in this session as a take: then press AutoCut on its timeline.
          </D.Description>
          {!connected ? (
            <HeyGenConnection compact />
          ) : (
            <>
              <AvatarPicker avatars={avatars.data ?? []} value={d.avatar_id} onChange={(id) => setD({ ...d, avatar_id: id })} />
              <VoicePicker voices={voices.data ?? []} value={d.voice_id} onChange={(id) => setD({ ...d, voice_id: id })} />
              <SpeedBg d={d} setD={setD} />
              <div className="rounded-[8px] border border-gold/50 bg-gold/10 p-3 text-[12px] leading-relaxed">
                About <b>{words} words ≈ {estSec} s</b> of video. This uses HeyGen credits{quotaMin != null ? ` (you have about ${quotaMin} left)` : ''}; the exact cost depends on your plan and avatar type.
                <label className="mt-2 flex items-center gap-2 font-semibold">
                  <input type="checkbox" checked={ok} onChange={(e) => setOk(e.target.checked)} /> Yes, spend credits and generate this video
                </label>
              </div>
              {gen.error && <p className="text-[12px] text-rec">{(gen.error as Error).message}</p>}
              <div className="flex justify-end gap-2">
                <D.Close asChild>
                  <Button>Cancel</Button>
                </D.Close>
                <Button variant="gold" disabled={!ok || !d.avatar_id || !d.voice_id || gen.isPending || !words} onClick={() => gen.mutate()}>
                  <Sparkles size={14} /> {gen.isPending ? 'Sending to HeyGen…' : 'Generate'}
                </Button>
              </div>
            </>
          )}
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}

export { Empty };
