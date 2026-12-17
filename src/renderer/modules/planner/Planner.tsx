/**
 * Video plans: paste the project's links (GitHub, Modrinth, CurseForge…), Claude works out what it does
 * and plans the video: script sections with narration, and a shot list with setup commands. Record the
 * shots (anywhere), drop the clips on their shots, voice the script (AI voice or microphone), and build
 * the sequence.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ClipboardList, Copy, Film, Plus, Sparkles, Trash2, Wand2, X } from 'lucide-react';
import type { Asset, Job } from '@shared/types';
import { planLength, sectionLength, sectionShots, shotFromName, VIDEO_KINDS, voSeconds, type PlanClip, type PlanInput, type PlanSection, type PlanShot, type VideoPlan } from '@shared/plan';
import { MG_TEMPLATES } from '@shared/mgTemplates';
import { api } from '../../lib/api';
import { useUi } from '../../lib/store';
import { useRunJob } from '../../lib/useRunJob';
import { cx } from '../../ui';
import { ASSET_MIME } from '../timeline/ProjectPanel';
import { MicRecorder, TtsVoicePicker, ttsPrefs } from '../timeline/VoiceTools';

const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;
const GRAPHICS = ['none', 'title-punch', 'chapter', 'lower-third', 'callout', 'stat-card', 'achievement', 'subscribe', 'clutch', 'countdown'];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitJob<T>(job: Job): Promise<T> {
  for (;;) {
    const j = await api.job(job.id);
    if (j.status === 'done') return j.result as T;
    if (j.status === 'error') throw new Error(j.error ?? 'Failed');
    await sleep(700);
  }
}

// ── the list in the project panel ───────────────────────────────────────────
export function PlansList() {
  const { projectId, selectedPlanId, selectPlan } = useUi();
  const qc = useQueryClient();
  const { data = [] } = useQuery({ queryKey: ['plans', projectId], queryFn: () => api.plans(projectId!), enabled: !!projectId });
  const remove = async (id: string, name: string) => {
    if (!confirm(`Delete the plan “${name}”? Its recorded clips and voice-overs stay in the media.`)) return;
    await api.deletePlan(id);
    if (selectedPlanId === id) selectPlan(null);
    qc.invalidateQueries({ queryKey: ['plans', projectId] });
  };
  return (
    <div className="flex min-h-0 flex-col border-t border-line" data-testid="plans">
      <div className="flex items-center gap-1.5 px-2.5 pb-1.5 pt-2.5">
        <span className="flex-1 text-[11px] font-bold uppercase tracking-wide text-ink-3">Video plans</span>
        <button onClick={() => selectPlan('new')} title="Plan a video from links" data-testid="new-plan" className="btn-dark grid h-7 w-7 place-items-center rounded-[6px]">
          <Plus size={14} />
        </button>
      </div>
      <div className="max-h-[22vh] min-h-0 space-y-0.5 overflow-y-auto px-2 pb-2">
        {!data.length && (
          <button onClick={() => selectPlan('new')} className="w-full rounded-[7px] border border-dashed border-line px-2 py-1.5 text-left text-[11px] text-ink-3 hover:text-ink">
            Paste a mod's links: ARK plans the script and the shots to record.
          </button>
        )}
        {data.map((p) => (
          <div
            key={p.id}
            onClick={() => selectPlan(p.id)}
            data-testid={`plan-${p.id}`}
            className={cx('group flex cursor-pointer items-center gap-2 rounded-[7px] border px-2 py-1.5', p.id === selectedPlanId ? 'gold-outline border-gold bg-raised' : 'border-transparent bg-panel-2 hover:bg-raised')}
          >
            <ClipboardList size={13} className={p.id === selectedPlanId ? 'text-gold' : 'text-ink-3'} />
            <div className="min-w-0 flex-1">
              <div className="truncate text-[12px] font-semibold">{p.name}</div>
              <div className="text-[10px] text-ink-3">
                {p.recorded}/{p.shots} shots · {mmss(p.length)}
              </div>
            </div>
            <button onClick={(e) => (e.stopPropagation(), remove(p.id, p.name))} className="hidden text-ink-3 hover:text-rec group-hover:block" title="Delete plan">
              <Trash2 size={12} />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

// ── settings (new plan, re-plan) ─────────────────────────────────────────────
const defaultInput = (): PlanInput => ({ links: [], notes: '', kind: 'showcase', length: 90, voice: 'tts', ttsVoice: ttsPrefs().voice ?? 'Puck', ttsStyle: ttsPrefs().style ?? 'hype' });

function InputForm({ value, onChange }: { value: PlanInput; onChange: (v: PlanInput) => void }) {
  const set = (p: Partial<PlanInput>) => onChange({ ...value, ...p });
  const [links, setLinks] = useState(value.links.join('\n'));
  const lbl = 'mb-1 block text-[11px] font-semibold uppercase tracking-wide text-ink-3';
  return (
    <div className="space-y-3">
      <div>
        <label className={lbl}>Links</label>
        <textarea
          value={links}
          onChange={(e) => (setLinks(e.target.value), set({ links: e.target.value.split(/\s+/).filter((l) => /\w\.\w/.test(l)) }))}
          onKeyDown={(e) => e.stopPropagation()}
          rows={3}
          placeholder={'https://github.com/you/your-mod\nhttps://modrinth.com/mod/your-mod\nhttps://www.curseforge.com/minecraft/mc-mods/your-mod'}
          className="field w-full resize-y px-2 py-1.5 font-mono text-[12px]"
          data-testid="plan-links"
        />
        <p className="mt-0.5 text-[11px] text-ink-3">GitHub repos, Modrinth and CurseForge pages, or any page about it. A mod page's source repo is read too.</p>
      </div>
      <div>
        <label className={lbl}>Notes (optional)</label>
        <textarea
          value={value.notes}
          onChange={(e) => set({ notes: e.target.value })}
          onKeyDown={(e) => e.stopPropagation()}
          rows={2}
          placeholder="What to focus on, what's new, the tone, a feature that isn't public yet…"
          className="field w-full resize-y px-2 py-1.5 text-[12px]"
          data-testid="plan-notes"
        />
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className={lbl}>Kind of video</label>
          <select value={value.kind} onChange={(e) => set({ kind: e.target.value as PlanInput['kind'], ...(e.target.value === 'short' && value.length > 60 ? { length: 45 } : {}), ...(e.target.value === 'trailer' && value.length > 90 ? { length: 60 } : {}) })} className="field h-8 w-full px-1.5 text-[12px]" data-testid="plan-kind">
            {VIDEO_KINDS.map((k) => (
              <option key={k.id} value={k.id}>
                {k.label}
              </option>
            ))}
          </select>
          <p className="mt-0.5 text-[11px] text-ink-3">{VIDEO_KINDS.find((k) => k.id === value.kind)?.hint}</p>
        </div>
        <div>
          <label className={lbl}>Length · {mmss(value.length)}</label>
          <input type="range" min={15} max={600} step={5} value={value.length} onChange={(e) => set({ length: +e.target.value })} className="mt-2 w-full accent-gold" data-testid="plan-length" />
        </div>
      </div>
      <div>
        <label className={lbl}>Narration</label>
        <div className="flex gap-1">
          {(
            [
              ['tts', 'AI voice'],
              ['mic', 'My voice'],
              ['none', 'None (music + text)'],
            ] as const
          ).map(([k, l]) => (
            <button key={k} onClick={() => set({ voice: k })} className={cx('h-8 flex-1 rounded-[6px] text-[12px] font-semibold', value.voice === k ? 'btn-gold' : 'btn-dark')} data-testid={`plan-voice-${k}`}>
              {l}
            </button>
          ))}
        </div>
        {value.voice === 'tts' && (
          <div className="mt-1.5">
            <TtsVoicePicker voice={value.ttsVoice} style={value.ttsStyle} onChange={(v) => set({ ttsVoice: v.voice, ttsStyle: v.style })} project={useUi.getState().projectId} />
          </div>
        )}
      </div>
    </div>
  );
}

function NewPlan() {
  const { projectId, selectPlan } = useUi();
  const qc = useQueryClient();
  const [input, setInput] = useState<PlanInput>(defaultInput);
  const job = useRunJob<{ id: string }>(
    (r) => {
      qc.invalidateQueries({ queryKey: ['plans', projectId] });
      selectPlan(r.id);
    },
    [['usage']],
  );
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-[640px] space-y-4 p-6">
        <div>
          <h1 className="text-[20px] font-bold">Plan a video</h1>
          <p className="text-[13px] text-ink-3">Paste your mod's links. Claude reads the code and the pages, works out what's worth showing, and writes the script and the exact shots to record, with the commands to set each one up.</p>
        </div>
        <InputForm value={input} onChange={setInput} />
        <button
          onClick={() => job.run(() => api.createPlan(projectId!, input))}
          disabled={job.busy || !projectId || (!input.links.length && !input.notes.trim())}
          className="btn-gold flex h-10 w-full items-center justify-center gap-2 rounded-[8px] text-[14px] font-semibold disabled:opacity-50"
          data-testid="plan-go"
        >
          <Wand2 size={16} /> {job.busy ? `${job.step ?? 'Working'}…` : 'Analyse and plan'}
        </button>
        {job.busy && <p className="text-center text-[12px] text-ink-3">Reading and planning takes a minute or two.</p>}
        {job.err && <p className="text-[12px] text-rec">{job.err}</p>}
      </div>
    </div>
  );
}

// ── a plan ──────────────────────────────────────────────────────────────────
export function PlannerView({ planId }: { planId: string }) {
  if (planId === 'new') return <NewPlan />;
  return <PlanEditor planId={planId} />;
}

function PlanEditor({ planId }: { planId: string }) {
  const { projectId, selectTimeline } = useUi();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['plan', planId], queryFn: () => api.plan(planId) });
  const [plan, setPlanState] = useState<VideoPlan | null>(null);
  const [tab, setTab] = useState<'script' | 'about' | 'settings'>('script');
  const [change, setChange] = useState('');
  const [note, setNote] = useState<string | null>(null);
  const saveT = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pending = useRef<VideoPlan | null>(null);
  useEffect(() => {
    if (q.data) setPlanState(q.data.plan);
  }, [q.data]);
  const flush = async () => {
    if (saveT.current) clearTimeout(saveT.current);
    saveT.current = null;
    if (pending.current) {
      const p = pending.current;
      pending.current = null;
      await api.savePlan(planId, { plan: p });
      qc.invalidateQueries({ queryKey: ['plans', projectId] });
    }
  };
  useEffect(() => () => void flush(), []); // eslint-disable-line react-hooks/exhaustive-deps
  const setPlan = (fn: (p: VideoPlan) => VideoPlan) =>
    setPlanState((p) => {
      if (!p) return p;
      const n = fn(p);
      pending.current = n;
      if (saveT.current) clearTimeout(saveT.current);
      saveT.current = setTimeout(() => void flush(), 600);
      return n;
    });
  const media = useQuery({ queryKey: ['assets', 'bin', projectId], queryFn: () => api.assets('broll,screen,music,voice,sfx,image,overlay', projectId) });
  const videos = (media.data ?? []).filter((a) => (a.kind === 'broll' || a.kind === 'screen') && !a.builtin);
  const revise = useRunJob<{ id: string }>(
    () => {
      setChange('');
      void q.refetch();
    },
    [['usage'], ['plans', projectId ?? '']],
  );
  const [voicing, setVoicing] = useState<string | null>(null);

  if (!plan) return <div className="grid h-full place-items-center text-[13px] text-ink-3">{q.error ? (q.error as Error).message : 'Loading…'}</div>;

  const total = planLength(plan);
  const recorded = plan.shots.filter((s) => s.clip).length;
  const needVoice = plan.input.voice !== 'none' ? plan.sections.filter((s) => s.vo.trim()) : [];
  const voiced = needVoice.filter((s) => s.voice && s.voice.text === s.vo).length;
  const setShot = (id: string, p: Partial<PlanShot>) => setPlan((x) => ({ ...x, shots: x.shots.map((s) => (s.id === id ? { ...s, ...p } : s)) }));
  const setSection = (id: string, p: Partial<PlanSection>) => setPlan((x) => ({ ...x, sections: x.sections.map((s) => (s.id === id ? { ...s, ...p } : s)) }));
  const clipOf = (a: Asset): PlanClip => ({ assetId: a.id, url: a.url, name: a.name, duration: a.duration });

  const matchClips = () => {
    const used = new Set(plan.shots.map((s) => s.clip?.assetId).filter(Boolean));
    const found = new Map<string, Asset>();
    for (const s of plan.shots) {
      if (s.clip) continue;
      const a = videos.find((v) => !used.has(v.id) && shotFromName(v.name, plan.shots.length) === s.n);
      if (a) (used.add(a.id), found.set(s.id, a));
    }
    if (found.size) setPlan((x) => ({ ...x, shots: x.shots.map((s) => (found.has(s.id) && !s.clip ? { ...s, clip: clipOf(found.get(s.id)!) } : s)) }));
    setNote(found.size ? `Matched ${found.size} clip${found.size === 1 ? '' : 's'} by name.` : 'No clips matched. Name your recordings "shot 3", "03" or "S03", or drag each clip onto its shot.');
  };
  const voiceSection = async (s: PlanSection) => {
    setVoicing(s.id);
    try {
      const { job } = await api.tts({ text: s.vo, voice: plan.input.ttsVoice, style: plan.input.ttsStyle, fishModel: ttsPrefs().fishModel, project: projectId, name: `VO ${plan.sections.indexOf(s) + 1} · ${s.heading}` });
      const r = await waitJob<{ asset: Asset; duration: number }>(job);
      setSection(s.id, { voice: { assetId: r.asset.id, url: r.asset.url, duration: r.duration, source: 'tts', text: s.vo } });
    } finally {
      setVoicing(null);
    }
  };
  const voiceAll = async () => {
    setNote(null);
    try {
      for (const s of needVoice) if (!s.voice || s.voice.text !== s.vo) await voiceSection(s);
      qc.invalidateQueries({ queryKey: ['assets'] });
    } catch (e) {
      setNote((e as Error).message);
    }
  };
  const build = async () => {
    await flush();
    const r = await api.buildPlan(planId);
    await qc.invalidateQueries({ queryKey: ['timelines', projectId] });
    selectTimeline(r.timelineId);
  };

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="plan-editor">
      {/* header */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line px-4 py-2.5">
        <div className="min-w-0 flex-1">
          <input
            defaultValue={plan.title}
            key={plan.title}
            onBlur={(e) => e.target.value !== plan.title && setPlan((x) => ({ ...x, title: e.target.value }))}
            onKeyDown={(e) => (e.stopPropagation(), e.key === 'Enter' && (e.target as HTMLInputElement).blur())}
            className="w-full truncate bg-transparent text-[16px] font-bold outline-none"
            aria-label="Video title"
            data-testid="plan-title"
          />
          <div className="text-[11px] text-ink-3">
            {plan.analysis.name} · {VIDEO_KINDS.find((k) => k.id === plan.input.kind)?.label} · {mmss(total)} of {mmss(plan.input.length)} planned
          </div>
        </div>
        <Stat label="Shots recorded" n={recorded} of={plan.shots.length} />
        {needVoice.length > 0 && <Stat label="Sections voiced" n={voiced} of={needVoice.length} />}
        <div className="flex gap-1.5">
          <button onClick={matchClips} className="btn-dark h-8 rounded-[7px] px-2.5 text-[12px] font-semibold" title="Attach imported clips named “shot 3”, “03”, “S03”… to their shots" data-testid="plan-match">
            Match clips
          </button>
          {plan.input.voice === 'tts' && needVoice.length > 0 && (
            <button onClick={voiceAll} disabled={!!voicing || voiced === needVoice.length} className="btn-dark flex h-8 items-center gap-1 rounded-[7px] px-2.5 text-[12px] font-semibold disabled:opacity-50" data-testid="plan-voice-all">
              <Sparkles size={13} /> {voicing ? 'Voicing…' : voiced ? 'Voice the rest' : 'Voice it all'}
            </button>
          )}
          <button onClick={build} className="btn-gold flex h-8 items-center gap-1.5 rounded-[7px] px-3 text-[12px] font-semibold" title="Lay the plan out as a new sequence: clips, voice-overs, titles and markers" data-testid="plan-build">
            <Film size={13} /> Build sequence
          </button>
        </div>
      </div>
      {/* change with AI + tabs */}
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2">
        <div className="flex gap-0.5">
          {(
            [
              ['script', 'Script & shots'],
              ['about', 'About the mod'],
              ['settings', 'Settings'],
            ] as const
          ).map(([k, l]) => (
            <button key={k} onClick={() => setTab(k)} className={cx('h-7 rounded-[6px] px-2.5 text-[12px] font-semibold', tab === k ? 'bg-raised text-gold' : 'text-ink-3 hover:text-ink')} data-testid={`plan-tab-${k}`}>
              {l}
            </button>
          ))}
        </div>
        <form
          className="flex min-w-[260px] flex-1 items-center gap-1"
          onSubmit={async (e) => {
            e.preventDefault();
            if (change.trim().length < 3 || revise.busy) return;
            await flush();
            void revise.run(() => api.revisePlan(planId, { change: change.trim() }));
          }}
        >
          <Sparkles size={13} className="shrink-0 text-gold" />
          <input
            value={change}
            onChange={(e) => setChange(e.target.value)}
            onKeyDown={(e) => e.stopPropagation()}
            disabled={revise.busy}
            placeholder={revise.busy ? `${revise.step ?? 'Changing the plan'}…` : 'Change with AI: “make it 60 seconds”, “more about the casino”, “funnier”'}
            className="field h-7 min-w-0 flex-1 px-2 text-[12px]"
            data-testid="plan-change"
          />
          <button disabled={revise.busy || change.trim().length < 3} className="btn-dark h-7 rounded-[6px] px-2.5 text-[12px] font-semibold disabled:opacity-40">
            {revise.busy ? '…' : 'Change'}
          </button>
        </form>
      </div>
      {(note || revise.err) && <div className={cx('px-4 py-1.5 text-[12px]', revise.err ? 'text-rec' : 'text-payoff')}>{revise.err ?? note}</div>}

      <div className="min-h-0 flex-1 overflow-y-auto">
        {tab === 'script' && (
          <div className="mx-auto max-w-[980px] space-y-3 p-4">
            {plan.sections.map((s, i) => (
              <SectionCard
                key={s.id}
                i={i}
                s={s}
                plan={plan}
                videos={videos}
                project={projectId}
                voicing={voicing === s.id}
                onVoice={() => voiceSection(s).catch((e) => setNote((e as Error).message))}
                setSection={(p) => setSection(s.id, p)}
                setShot={setShot}
                clipOf={clipOf}
              />
            ))}
            <p className="pb-6 text-center text-[11px] text-ink-3">Record each shot a little longer than its time. Build sequence lays everything out; shots you haven't recorded yet show as cards saying what goes there.</p>
          </div>
        )}
        {tab === 'about' && <About plan={plan} onTitle={(t) => setPlan((x) => ({ ...x, title: t }))} />}
        {tab === 'settings' && (
          <SettingsTab
            plan={plan}
            busy={revise.busy}
            onReplan={async (input) => {
              await flush();
              void revise.run(() => api.revisePlan(planId, { change: '', input }));
            }}
          />
        )}
      </div>
    </div>
  );
}

function Stat({ label, n, of }: { label: string; n: number; of: number }) {
  return (
    <div className="text-right">
      <div className={cx('text-[15px] font-bold tabular-nums', n === of ? 'text-payoff' : 'text-ink')}>
        {n}/{of}
      </div>
      <div className="text-[10px] uppercase tracking-wide text-ink-3">{label}</div>
    </div>
  );
}

function SectionCard(props: {
  i: number;
  s: PlanSection;
  plan: VideoPlan;
  videos: Asset[];
  project: string | null;
  voicing: boolean;
  onVoice: () => void;
  setSection: (p: Partial<PlanSection>) => void;
  setShot: (id: string, p: Partial<PlanShot>) => void;
  clipOf: (a: Asset) => PlanClip;
}) {
  const { i, s, plan, setSection } = props;
  const shots = sectionShots(plan, s);
  const shotSecs = shots.reduce((a, x) => a + x.duration, 0);
  const vo = voSeconds(s.vo);
  const stale = s.voice && s.voice.text !== s.vo;
  const narrated = plan.input.voice !== 'none';
  return (
    <div className="rounded-[10px] border border-line bg-panel" data-testid={`section-${s.id}`}>
      <div className="flex items-center gap-2 border-b border-line px-3 py-2">
        <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-raised text-[11px] font-bold text-gold">{i + 1}</span>
        <input defaultValue={s.heading} onBlur={(e) => e.target.value !== s.heading && setSection({ heading: e.target.value })} onKeyDown={(e) => e.stopPropagation()} className="min-w-0 flex-1 bg-transparent text-[14px] font-bold outline-none" aria-label="Section" />
        <span className="text-[11px] tabular-nums text-ink-3">{mmss(sectionLength(plan, s))}</span>
      </div>
      <div className="grid gap-3 p-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)]">
        {/* words */}
        <div className="space-y-2">
          {narrated && (
            <div>
              <div className="mb-0.5 flex items-center justify-between text-[10px] font-semibold uppercase tracking-wide text-ink-3">
                <span>Narration</span>
                <span className={cx('normal-case tracking-normal', vo > shotSecs + 0.5 ? 'text-rec' : '')} title="Spoken length vs the shots' length">
                  {vo.toFixed(1)} s spoken · {shotSecs.toFixed(1)} s of shots
                </span>
              </div>
              <textarea
                value={s.vo}
                onChange={(e) => setSection({ vo: e.target.value })}
                onKeyDown={(e) => e.stopPropagation()}
                rows={Math.max(2, Math.ceil(s.vo.length / 60))}
                className="field w-full resize-y px-2 py-1.5 text-[13px] leading-snug"
                data-testid={`vo-${s.id}`}
              />
              <div className="mt-1 flex flex-wrap items-center gap-1.5">
                {s.voice && <audio src={s.voice.url} controls className="h-7 max-w-[220px]" />}
                {s.voice && (
                  <span className={cx('text-[10px]', stale ? 'text-gold' : 'text-payoff')}>
                    {stale ? 'script changed since' : <Check size={11} className="inline" />} {s.voice.source === 'tts' ? 'AI' : 'mic'} · {s.voice.duration.toFixed(1)} s
                  </span>
                )}
                {s.voice && (
                  <button onClick={() => setSection({ voice: null })} className="text-ink-3 hover:text-rec" title="Remove this voice-over (it stays in the media)">
                    <X size={12} />
                  </button>
                )}
                <span className="flex-1" />
                {s.vo.trim() && (
                  <button onClick={props.onVoice} disabled={props.voicing} className="btn-dark flex h-7 items-center gap-1 rounded-[6px] px-2 text-[11px] font-semibold disabled:opacity-50" data-testid={`voice-ai-${s.id}`}>
                    <Sparkles size={12} /> {props.voicing ? 'Speaking…' : s.voice ? 'Redo with AI' : 'AI voice'}
                  </button>
                )}
                <MicRecorder compact project={props.project} name={`VO ${i + 1} · ${s.heading}`} onSaved={(a) => setSection({ voice: { assetId: a.id, url: a.url, duration: a.duration ?? 0, source: 'mic', text: s.vo } })} />
              </div>
            </div>
          )}
          <div>
            <div className="mb-0.5 text-[10px] font-semibold uppercase tracking-wide text-ink-3">On screen</div>
            <div className="flex gap-1">
              <input defaultValue={s.onscreen} onBlur={(e) => e.target.value !== s.onscreen && setSection({ onscreen: e.target.value })} onKeyDown={(e) => e.stopPropagation()} placeholder="Big text" className="field h-7 min-w-0 flex-1 px-2 text-[12px]" />
              <select value={s.graphic} onChange={(e) => setSection({ graphic: e.target.value })} className="field h-7 w-[120px] px-1 text-[11px]" aria-label="Graphic">
                {GRAPHICS.map((g) => (
                  <option key={g} value={g}>
                    {g === 'none' ? 'No graphic' : (MG_TEMPLATES.find((t) => t.id === g)?.name ?? g)}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>
        {/* shots */}
        <div className="space-y-1.5">
          {shots.map((sh) => (
            <ShotCard key={sh.id} sh={sh} videos={props.videos} plan={plan} setShot={(p) => props.setShot(sh.id, p)} clipOf={props.clipOf} />
          ))}
        </div>
      </div>
    </div>
  );
}

/** "/give @s mod:item" in a setup step → the command to copy. */
const commandIn = (step: string) => step.match(/(\/[a-z][\w:]*(?:\s+[^|,;]+?)?)(?=\s*(?:$|\||;|,\s*(?:\/|then|and)\b|\(|\s{2}))/i)?.[1]?.trim() ?? null;

function ShotCard({ sh, videos, plan, setShot, clipOf }: { sh: PlanShot; videos: Asset[]; plan: VideoPlan; setShot: (p: Partial<PlanShot>) => void; clipOf: (a: Asset) => PlanClip }) {
  const [over, setOver] = useState(false);
  const [open, setOpen] = useState(!sh.clip);
  const [copied, setCopied] = useState<number | null>(null);
  const used = useMemo(() => new Set(plan.shots.filter((x) => x.id !== sh.id).map((x) => x.clip?.assetId)), [plan.shots, sh.id]);
  const copy = async (t: string, i: number) => {
    await navigator.clipboard.writeText(t).catch(() => {});
    setCopied(i);
    setTimeout(() => setCopied(null), 1200);
  };
  return (
    <div
      onDragOver={(e) => {
        if (![...e.dataTransfer.types].includes(ASSET_MIME)) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        setOver(false);
        const raw = e.dataTransfer.getData(ASSET_MIME);
        if (!raw) return;
        e.preventDefault();
        const a = JSON.parse(raw) as Asset;
        if (a.width || a.kind === 'broll' || a.kind === 'screen') setShot({ clip: clipOf(a) });
      }}
      className={cx('rounded-[8px] border bg-panel-2', over ? 'border-gold' : sh.clip ? 'border-payoff/40' : 'border-line')}
      data-testid={`shot-${sh.n}`}
    >
      <div className="flex cursor-pointer items-center gap-2 px-2.5 py-1.5" onClick={() => setOpen(!open)}>
        <span className={cx('rounded-[4px] px-1.5 text-[10px] font-bold', sh.clip ? 'bg-payoff/20 text-payoff' : 'bg-raised text-gold')}>#{sh.n}</span>
        <span className="min-w-0 flex-1 truncate text-[12px] font-semibold">{sh.title}</span>
        <input
          type="number"
          min={1}
          max={20}
          step={0.5}
          value={sh.duration}
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
          onChange={(e) => setShot({ duration: Math.max(1, Math.min(20, +e.target.value || 1)) })}
          className="field h-6 w-12 px-1 text-right text-[11px]"
          aria-label="Seconds in the video"
        />
        <span className="text-[10px] text-ink-3">s</span>
      </div>
      {open && (
        <div className="space-y-1.5 border-t border-line px-2.5 py-2 text-[12px]">
          <p className="leading-snug text-ink">{sh.what}</p>
          {sh.setup.length > 0 && (
            <ul className="space-y-0.5">
              {sh.setup.map((st, i) => {
                const cmd = commandIn(st);
                return (
                  <li key={i} className="flex items-start gap-1.5 text-[11px] leading-snug text-ink-2">
                    <span className="mt-[5px] h-1 w-1 shrink-0 rounded-full bg-ink-3" />
                    <span className="flex-1">{st}</span>
                    {cmd && (
                      <button onClick={() => copy(cmd, i)} className="flex shrink-0 items-center gap-0.5 rounded bg-raised px-1 font-mono text-[10px] text-ink-3 hover:text-ink" title={`Copy ${cmd}`}>
                        {copied === i ? <Check size={10} /> : <Copy size={10} />} copy
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {sh.camera && <p className="text-[11px] text-ink-3">🎥 {sh.camera}</p>}
        </div>
      )}
      <div className="flex items-center gap-1.5 border-t border-line px-2.5 py-1.5">
        {sh.clip ? (
          <>
            <Film size={12} className="text-payoff" />
            <span className="min-w-0 flex-1 truncate text-[11px]">{sh.clip.name}</span>
            {sh.clip.duration != null && (
              <span className={cx('text-[10px]', sh.clip.duration < sh.duration ? 'text-gold' : 'text-ink-3')} title={sh.clip.duration < sh.duration ? 'Shorter than the shot: it will be cut short' : ''}>
                {sh.clip.duration.toFixed(1)} s
              </span>
            )}
            <button onClick={() => setShot({ clip: null })} className="text-ink-3 hover:text-rec" title="Detach the clip">
              <X size={12} />
            </button>
          </>
        ) : (
          <>
            <span className="flex-1 text-[11px] text-ink-3">Drop the recording here, or</span>
            <select
              value=""
              onChange={(e) => {
                const a = videos.find((v) => v.id === e.target.value);
                if (a) setShot({ clip: clipOf(a) });
              }}
              className="field h-6 max-w-[150px] px-1 text-[11px]"
              aria-label="Pick a clip"
              data-testid={`shot-pick-${sh.n}`}
            >
              <option value="">pick a clip…</option>
              {videos.map((v) => (
                <option key={v.id} value={v.id} disabled={used.has(v.id)}>
                  {v.name}
                </option>
              ))}
            </select>
          </>
        )}
      </div>
    </div>
  );
}

function About({ plan, onTitle }: { plan: VideoPlan; onTitle: (t: string) => void }) {
  const a = plan.analysis;
  const h = 'mb-1 text-[11px] font-bold uppercase tracking-wide text-ink-3';
  return (
    <div className="mx-auto max-w-[820px] space-y-5 p-5 text-[13px]">
      <div>
        <h2 className="text-[18px] font-bold">{a.name}</h2>
        <p className="text-ink-2">{a.one_liner}</p>
        <p className="mt-2 leading-relaxed">{a.summary}</p>
        <p className="mt-1 text-[12px] text-ink-3">For: {a.audience}</p>
      </div>
      <div>
        <div className={h}>Features · how good they look on video</div>
        <div className="space-y-1">
          {a.features.map((f, i) => (
            <div key={i} className="rounded-[8px] bg-panel px-3 py-2">
              <div className="flex items-center gap-2">
                <span className="flex-1 font-semibold">{f.name}</span>
                <span className="text-gold" title={`${f.wow}/5`}>
                  {'★'.repeat(f.wow)}
                  <span className="text-ink-3">{'★'.repeat(5 - f.wow)}</span>
                </span>
              </div>
              <div className="text-[12px] text-ink-2">{f.what}</div>
              <div className="text-[11px] text-ink-3">Show it: {f.show}</div>
            </div>
          ))}
        </div>
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <div>
          <div className={h}>Titles · click to use</div>
          {plan.title_options.map((t) => (
            <button key={t} onClick={() => onTitle(t)} className={cx('block w-full rounded-[6px] px-2 py-1 text-left hover:bg-raised', t === plan.title && 'text-gold')}>
              {t}
            </button>
          ))}
        </div>
        <div>
          <div className={h}>Opening hooks</div>
          <ul className="list-disc space-y-0.5 pl-4 text-ink-2">
            {a.hooks.map((x, i) => (
              <li key={i}>{x}</li>
            ))}
          </ul>
        </div>
        <div>
          <div className={h}>Music</div>
          <p className="text-ink-2">{plan.music}</p>
        </div>
        <div>
          <div className={h}>Thumbnail</div>
          <p className="text-ink-2">{plan.thumbnail}</p>
        </div>
      </div>
      <div>
        <div className={h}>Recording tips</div>
        <ul className="list-disc space-y-0.5 pl-4 text-ink-2">
          {plan.tips.map((x, i) => (
            <li key={i}>{x}</li>
          ))}
        </ul>
      </div>
      <div>
        <div className={h}>What was read</div>
        {plan.sources.map((s) => (
          <div key={s.url} className="text-[12px] text-ink-3">
            {s.kind} · {s.title} · {Math.round(s.chars / 1000)}k characters
          </div>
        ))}
        {plan.reading.map((n, i) => (
          <div key={i} className="text-[12px] text-gold">
            {n}
          </div>
        ))}
      </div>
    </div>
  );
}

function SettingsTab({ plan, busy, onReplan }: { plan: VideoPlan; busy: boolean; onReplan: (i: PlanInput) => void }) {
  const [input, setInput] = useState<PlanInput>(plan.input);
  return (
    <div className="mx-auto max-w-[640px] space-y-4 p-5">
      <InputForm value={input} onChange={setInput} />
      <button onClick={() => onReplan(input)} disabled={busy} className="btn-gold flex h-9 w-full items-center justify-center gap-2 rounded-[8px] text-[13px] font-semibold disabled:opacity-50" data-testid="plan-replan">
        <Wand2 size={15} /> {busy ? 'Planning…' : 'Re-plan with these settings'}
      </button>
      <p className="text-[11px] text-ink-3">Re-planning keeps the clips and voice-overs of shots and sections that stay the same.</p>
    </div>
  );
}

