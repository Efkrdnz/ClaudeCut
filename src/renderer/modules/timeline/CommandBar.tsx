import { useEffect, useRef, useState } from 'react';
import { Bot, Check, Crosshair, Eraser, PanelRightClose, RotateCcw, Scissors, SendHorizontal, Sparkles, Undo2, X } from 'lucide-react';
import { DEFAULT_CLEANUP, type CleanupOptions, type SourceInfo } from '@shared/cleanup';
import { CleanupCard } from './CleanupCard';
import { addClips, edlDuration, newId, type Clip, type Edl } from '@shared/edl';
import { applyAnimations, applyCuts, applyMarkers, applySpeed, applyTransitions, buildFxClips, cutTimes, resolveTrigger, type EditPlan, type Moment } from '@shared/fxbuild';
import { makeSmooth } from '../../lib/flow';
import type { Job } from '@shared/types';
import { api } from '../../lib/api';
import { apply, cancelPreview, flushSave, redo, setPlayhead, setPlaying, undo, useEdl } from '../../lib/edlStore';
import { setRegion, startDrawing, stopDrawing, useFxUi } from '../../lib/fxUi';
import { resolveIcons } from '../../lib/icons';
import { useJob } from '../../lib/useJob';
import { Button, cx } from '../../ui';
import { SaveAs, useInvalidatePresets, usePresets } from './Presets';

const SFX = ['bing', 'ding', 'coin', 'pop', 'whoosh', 'hit', 'boom', 'riser'];
const EXAMPLES = [
  'remove the silences and the ums',
  'only keep the talking and add captions',
  'every time I say "look at those obsidian towers" make the towers blink red twice',
  'at each marker add a 🍉 with +1 that floats up, a bing sound, and a counter top right',
  'shake the screen and zoom in 1.3× here',
  'slowly zoom in on this clip over 3 seconds',
  'add quick crossfades between all the clips',
  'slide the title in from the left and fade it out at the end',
  'put "NO WAY" in big yellow text at the playhead',
  'highlight the cow while it’s on screen',
  'cut the music at every beat',
  'put a marker on every bar of the music',
  'shake the screen on every drop',
];
type Grid = { beats: number[]; downbeats: number[]; bpm: number | null };
/** Beat moments at a density: every bar, every 2 beats, every beat, or every half beat. */
function gridMoments(g: Grid, density: 'bar' | '2' | '1' | 'half', from = 0, to = Infinity): Moment[] {
  const inR = (t: number) => t >= from - 1e-3 && t <= to + 1e-3;
  if (density === 'bar') return g.downbeats.filter(inR).map((t, i) => ({ t, label: `bar ${i + 1}` }));
  const b = g.beats.filter(inR);
  if (density === '2') return b.filter((_, i) => i % 2 === 0).map((t, i) => ({ t, label: `beat ${i * 2 + 1}` }));
  if (density === '1') return b.map((t, i) => ({ t, label: `beat ${i + 1}` }));
  const out: Moment[] = [];
  b.forEach((t, i) => {
    out.push({ t, label: `beat ${i + 1}` });
    if (b[i + 1] != null && b[i + 1] - t < 2.5) out.push({ t: Math.round(((t + b[i + 1]) / 2) * 1000) / 1000, label: `beat ${i + 1}½` });
  });
  return out;
}
const fmt = (t: number) => `${Math.floor(t / 60)}:${(t % 60).toFixed(2).padStart(5, '0')}`;

interface Proposal {
  command: string;
  plan: EditPlan;
  moments: Moment[];
  picked: Record<number, boolean>;
  wordsSource: string;
  patches: { id: string; set: Partial<Clip> }[];
  grid: Grid | null;
  density: 'bar' | '2' | '1' | 'half' | null;
}

/** Moments the app can work out again by itself (the rest come from the server: vision, audio). */
const refindable = (plan: EditPlan) => ['phrase', 'markers', 'times', 'playhead', 'selection', 'every', 'cuts'].includes(plan.trigger.kind);

/** Actions that don't need moments: crop / colour, scoped animation, transitions on every cut. */
const needsMoments = (plan: EditPlan) =>
  plan.actions.some(
    (a) =>
      !(
        a.type === 'crop' ||
        a.type === 'adjust' ||
        a.type === 'key' ||
        ((a.type === 'animate' || a.type === 'speed') && a.scope && a.scope !== 'at_moments') ||
        (a.type === 'speed' && ['playhead', 'selection'].includes(plan.trigger.kind)) ||
        (a.type === 'transition' && a.all_cuts)
      ),
  );

interface CleanupProp {
  title: string;
  sources: Record<string, SourceInfo>;
  wordsSource: string;
  notes: string[];
  initial: CleanupOptions;
}

type MsgStatus = 'thinking' | 'pending' | 'applied' | 'dismissed' | 'answer' | 'error' | 'cleanup';
export interface ChatMsg {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  at: string;
  status?: MsgStatus;
  /** The plan Claude made (kept for follow-ups). */
  plan?: EditPlan;
  /** Live review card, while it's waiting for Apply. */
  prop?: Proposal;
  clean?: CleanupProp;
  /** What applying did. */
  summary?: string;
  job?: string;
}

/** The edit each applied message made, so a follow-up can take it back (this session only). */
const appliedFrom = new Map<string, Edl>();
const canTakeBack = (id: string) => {
  const before = appliedFrom.get(id);
  const past = useEdl.getState().past;
  return !!before && past[past.length - 1]?.edl === before;
};

const nowIso = () => new Date().toISOString();
const turnStatus = (s?: MsgStatus) => (s === 'applied' ? 'applied' : s === 'dismissed' ? 'dismissed' : s === 'pending' || s === 'cleanup' ? 'pending' : s === 'error' ? 'error' : 'answer');

/** The AI editor as a chat: you talk, Claude answers, plans, asks; plans are reviewed and applied from the chat. */
export function ChatPanel({ timelineId, onClose }: { timelineId: string; onClose?(): void }) {
  const [msgs, setMsgs] = useState<ChatMsg[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [text, setText] = useState('');
  const [started, setStarted] = useState<Job | null>(null);
  const [busy, setBusy] = useState(false);
  const [info, setInfo] = useState<string | null>(null);
  const [cleanJob, setCleanJob] = useState<Job | null>(null);
  const job = useJob(started, [['usage']]);
  const cjob = useJob(cleanJob, []);
  const running = job?.status === 'running';
  const recipes = usePresets('recipe');
  const invalidatePresets = useInvalidatePresets();
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const msgsRef = useRef(msgs);
  msgsRef.current = msgs;

  // load / save the chat with the timeline
  useEffect(() => {
    let off = false;
    api
      .chat(timelineId)
      .then((r) => {
        if (off) return;
        // a reply that was still being worked on when the app closed can't come back
        const m = (r.messages as ChatMsg[]).map((x) => (x.status === 'thinking' ? { ...x, status: 'error' as const, text: 'Interrupted. Send it again.' } : x));
        setMsgs(m);
        setLoaded(true);
      })
      .catch(() => setLoaded(true));
    return () => {
      off = true;
    };
  }, [timelineId]);
  useEffect(() => {
    if (!loaded) return;
    const t = setTimeout(() => api.saveChat(timelineId, msgs.slice(-200)).catch(() => {}), 400);
    return () => clearTimeout(t);
  }, [msgs, loaded, timelineId]);
  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight, behavior: 'smooth' });
  }, [msgs.length, running, msgs[msgs.length - 1]?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  const patch = (id: string, p: Partial<ChatMsg>) => setMsgs((m) => m.map((x) => (x.id === id ? { ...x, ...p } : x)));
  const thinkingId = () => [...msgsRef.current].reverse().find((m) => m.status === 'thinking')?.id;

  useEffect(() => {
    const id = thinkingId();
    if (cjob?.status === 'done' && id) {
      const r = cjob.result as { sources: Record<string, SourceInfo>; wordsSource: string };
      const none = !Object.keys(r.sources).length;
      patch(id, {
        status: none ? 'answer' : 'cleanup',
        text: none ? 'There is no video on the main track (V1) to clean up.' : 'Here’s the clean-up. Pick what to cut, preview it, then apply.',
        clean: none ? undefined : { title: 'Clean up the main video', sources: r.sources, wordsSource: r.wordsSource, notes: [], initial: DEFAULT_CLEANUP },
      });
      setCleanJob(null);
    }
    if (cjob?.status === 'error' && id) patch(id, { status: 'error', text: cjob.error ?? 'Clean-up failed' });
  }, [cjob?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const id = thinkingId();
    if (!id) return;
    if (job?.status === 'done') {
      const r = job.result as { plan: EditPlan; moments: Moment[]; wordsSource: string; cleanup?: { sources: Record<string, SourceInfo> }; patches?: { id: string; set: Partial<Clip> }[]; beatGrid?: Grid | null };
      const reply = r.plan.reply?.trim() || r.plan.understood;
      const command = [...msgsRef.current].reverse().find((m) => m.role === 'user')?.text ?? '';
      if (r.plan.ask) return patch(id, { status: 'answer', text: reply, plan: r.plan });
      if (r.cleanup) {
        const op = r.plan.operation ?? { type: 'cleanup' };
        return patch(id, {
          status: 'cleanup',
          text: reply,
          plan: r.plan,
          clean: {
            title: r.plan.understood,
            sources: r.cleanup.sources,
            wordsSource: r.wordsSource,
            notes: r.plan.notes,
            initial: { silences: !!op.silences, fillers: !!op.fillers, speechOnly: !!op.speech_only, captions: !!op.captions, maxPause: op.max_pause ?? DEFAULT_CLEANUP.maxPause },
          },
        });
      }
      const tg = r.plan.trigger;
      const density = r.beatGrid && tg.kind === 'audio' && (tg.audio_event === 'beat' || tg.audio_event === 'downbeat') ? (tg.audio_event === 'downbeat' ? 'bar' : tg.every === 2 ? '2' : tg.every && tg.every < 1 ? 'half' : tg.every && tg.every >= 4 ? 'bar' : '1') : null;
      patch(id, {
        status: 'pending',
        text: reply,
        plan: r.plan,
        prop: {
          command,
          plan: r.plan,
          moments: r.moments,
          picked: Object.fromEntries(r.moments.map((_, i) => [i, true])),
          wordsSource: r.wordsSource,
          patches: r.patches ?? [],
          grid: r.beatGrid ?? null,
          density,
        },
      });
      if (r.plan.needs_region && !useFxUi.getState().region) startDrawing(r.plan.region_prompt || 'Drag a box around the target');
    }
    if (job?.status === 'error') patch(id, { status: 'error', text: job.error ?? 'Something went wrong.' });
  }, [job?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Waiting cards are dropped when you move on. */
  const supersede = (m: ChatMsg[]) => m.map((x) => (x.status === 'pending' || x.status === 'cleanup' ? { ...x, status: 'dismissed' as const, prop: undefined, clean: undefined } : x));

  const send = async (recipe?: { command: string; plan: EditPlan }) => {
    const e = useEdl.getState();
    const command = recipe?.command ?? text.trim();
    if (!e.live || !command || running) return;
    setRegion(null);
    stopDrawing();
    cancelPreview();
    const history = msgsRef.current
      .filter((m) => m.status !== 'thinking')
      .slice(-20)
      .map((m) => ({ role: m.role, text: m.text, status: m.role === 'assistant' ? turnStatus(m.status) : undefined, plan: m.plan }));
    const user: ChatMsg = { id: newId(), role: 'user', text: command, at: nowIso() };
    const think: ChatMsg = { id: newId(), role: 'assistant', text: '', at: nowIso(), status: 'thinking' };
    setMsgs((m) => [...supersede(m), user, think]);
    setText('');
    await flushSave();
    // "this clip": the selected one, or else the picture under the playhead
    const sel =
      e.live.clips.find((c) => c.id === e.selection[0]) ?? ['V2', 'V1'].map((l) => e.live!.clips.find((c) => c.lane === l && e.playhead >= c.start && e.playhead < c.start + c.duration)).find(Boolean);
    try {
      const r = await api.editCommand(timelineId, {
        command,
        plan: recipe?.plan,
        edl: e.live,
        playhead: e.playhead,
        selection: sel ? { start: sel.start, end: sel.start + sel.duration } : null,
        selectedIds: e.selection,
        history,
      });
      setStarted(r.job);
    } catch (x) {
      patch(think.id, { status: 'error', text: (x as Error).message });
    }
  };

  const quickClean = async () => {
    const e = useEdl.getState();
    if (!e.live || running) return;
    cancelPreview();
    const think: ChatMsg = { id: newId(), role: 'assistant', text: '', at: nowIso(), status: 'thinking' };
    setMsgs((m) => [...supersede(m), { id: newId(), role: 'user', text: 'Clean up the main video', at: nowIso() }, think]);
    try {
      setCleanJob((await api.cleanupSources(e.live)).job);
    } catch (x) {
      patch(think.id, { status: 'error', text: (x as Error).message });
    }
  };

  // Re-find moments (after dropping more markers, or with the playhead somewhere else)
  const refind = async (m: ChatMsg) => {
    const prop = m.prop;
    if (!prop || !refindable(prop.plan)) return;
    const e = useEdl.getState().live!;
    const words = prop.plan.trigger.kind === 'phrase' ? (await api.timelineWords(e)).words : [];
    const moments = resolveTrigger(prop.plan.trigger, { words, markers: e.markers, playhead: useEdl.getState().playhead, selection: null, duration: edlDuration(e), cuts: cutTimes(e) });
    patch(m.id, { prop: { ...prop, moments, picked: Object.fromEntries(moments.map((_, i) => [i, true])) } });
  };

  /** The last applied change, if it is still the newest edit (so it can be taken back). */
  const lastApplied = (before: string) => {
    const i = msgsRef.current.findIndex((x) => x.id === before);
    return [...msgsRef.current.slice(0, i)].reverse().find((x) => x.status === 'applied' && x.role === 'assistant');
  };

  const doApply = async (m: ChatMsg, replace: boolean) => {
    const prop = m.prop;
    if (!prop) return;
    setBusy(true);
    try {
      // a revision: take the previous change back first
      const prev = replace ? lastApplied(m.id) : undefined;
      let replaced = false;
      if (prev && canTakeBack(prev.id)) {
        undo();
        replaced = true;
      }
      const icons = await resolveIcons(prop.plan.actions.map((a) => a.icon ?? '').filter(Boolean));
      const e = useEdl.getState().live!;
      const chosen = prop.moments.filter((_, i) => prop.picked[i]);
      const ts = chosen.map((x) => x.t);
      const built = buildFxClips(
        prop.plan,
        chosen.map((x) => ({ t: x.t, dur: x.dur, track: x.track?.length ? x.track : undefined, mask: x.mask })),
        {
          region: useFxUi.getState().region,
          duration: edlDuration(e),
          icon: (i) => icons.get(i) ?? null,
          sfxUrl: (n) => `/media/sfx/${n}.wav`,
          sfxNames: SFX,
        },
      );
      const selIds = useEdl.getState().selection;
      const sel = selIds[0] ?? null;
      const patched = (x: typeof e) => ({
        ...x,
        clips: x.clips.map((c) => {
          const p = prop.patches.find((q) => q.id === c.id);
          return p ? { ...c, ...p.set } : c;
        }),
      });
      const step = (x: typeof e) => {
        const a1 = applyAnimations(addClips(patched(x), built.clips), prop.plan, ts, sel);
        const t1 = applyTransitions(a1.edl, prop.plan, ts);
        const c1 = applyCuts(t1.edl, prop.plan, ts, selIds);
        const s1 = applySpeed(c1.edl, prop.plan, ts, selIds);
        return {
          edl: applyMarkers(s1.edl, prop.plan, chosen),
          changed: [...a1.changed, ...t1.changed, ...c1.changed, ...s1.changed],
          smooth: s1.smooth,
          warnings: [...a1.warnings, ...t1.warnings, ...c1.warnings, ...s1.warnings],
        };
      };
      const anim = step(e);
      anim.changed.push(...prop.patches.map((p) => p.id));
      const marks = prop.plan.actions.some((a) => a.type === 'marker') ? chosen.length : 0;
      if (!built.clips.length && !anim.changed.length && !marks) {
        if (replaced) redo();
        throw new Error([...built.warnings, ...anim.warnings][0] ?? 'Nothing to add: tick at least one moment.');
      }
      const warns = [...built.warnings, ...anim.warnings];
      const summary = `${ts.length} moment${ts.length === 1 ? '' : 's'}${built.clips.length ? `, ${built.clips.length} clips` : ''}${marks ? `, ${marks} markers` : ''}${anim.changed.length ? `, changed ${anim.changed.length} clip${anim.changed.length === 1 ? '' : 's'}` : ''}`;
      const before = useEdl.getState().edl!;
      apply(
        (x) => ({
          ...step(x).edl,
          decisions: [
            ...x.decisions,
            {
              id: newId(),
              by: 'claude' as const,
              summary: `“${prop.command}”: ${prop.plan.understood} (${summary})${warns.length ? ` · ${warns.join(' ')}` : ''}`,
              clipIds: [...built.clips.map((c) => c.id), ...anim.changed],
              at: new Date().toISOString(),
            },
          ],
        }),
        `AI: ${prop.command.slice(0, 40)}`,
      );
      appliedFrom.set(m.id, before);
      setMsgs((all) =>
        all.map((x) =>
          x.id === m.id
            ? { ...x, status: 'applied' as const, prop: undefined, summary: `${replaced ? 'Replaced the previous change · ' : ''}${summary}${warns.length ? ` · ${warns.join(' ')}` : ''}` }
            : replaced && x.id === prev!.id
              ? { ...x, status: 'dismissed' as const, summary: 'Replaced by a later change' }
              : x,
        ),
      );
      setRegion(null);
      stopDrawing();
      // smooth slow-mo: render the optical-flow frames for the slowed clips (in the background)
      if (anim.smooth.length) {
        setInfo(`Rendering smooth slow-mo for ${anim.smooth.length} clip${anim.smooth.length === 1 ? '' : 's'} (optical flow)…`);
        (async () => {
          const notes: string[] = [];
          for (const id of anim.smooth) notes.push(await makeSmooth(id).catch((x) => (x as Error).message));
          setInfo(notes.join(' '));
        })();
      }
    } catch (x) {
      setInfo((x as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const dismiss = (m: ChatMsg) => {
    patch(m.id, { status: 'dismissed', prop: undefined, clean: undefined });
    setRegion(null);
    stopDrawing();
    cancelPreview();
  };
  const takeBack = (m: ChatMsg) => {
    if (!canTakeBack(m.id)) return;
    undo();
    patch(m.id, { status: 'dismissed', summary: 'Undone' });
  };

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden rounded-[8px] border border-line bg-panel-2" data-testid="ai-chat">
      <div className="flex shrink-0 items-center gap-2 border-b border-line px-2.5 py-1.5">
        <Bot size={15} className="text-gold" />
        <span className="flex-1 text-[12px] font-bold">AI editor</span>
        {msgs.length > 0 && (
          <button
            onClick={() => confirm('Clear this chat? Edits already applied stay.') && (setMsgs([]), cancelPreview())}
            className="text-ink-3 hover:text-ink"
            title="Clear the chat"
            data-testid="chat-clear"
          >
            <Eraser size={13} />
          </button>
        )}
        {onClose && (
          <button onClick={onClose} className="text-ink-3 hover:text-ink" title="Hide the chat (Ctrl+J)">
            <PanelRightClose size={14} />
          </button>
        )}
      </div>

      <div ref={list} className="min-h-0 flex-1 space-y-2 overflow-y-auto p-2.5" data-testid="chat-messages">
        {!msgs.length && loaded && (
          <div className="space-y-2 text-[12px] text-ink-3">
            <p>Tell me what to do with the video, or ask me about it. I’ll show you each change before it’s made, and you can follow up: “faster”, “make it red instead”, “undo that”.</p>
            <div className="space-y-1">
              {EXAMPLES.slice(0, 6).map((x) => (
                <button key={x} onClick={() => (setText(x), input.current?.focus())} className="block w-full rounded-[6px] bg-panel px-2 py-1.5 text-left text-ink-2 hover:text-gold">
                  {x}
                </button>
              ))}
            </div>
          </div>
        )}
        {msgs.map((m) =>
          m.role === 'user' ? (
            <div key={m.id} className="ml-6 rounded-[10px] rounded-br-[3px] bg-raised px-2.5 py-1.5 text-[12.5px] leading-snug text-ink" data-testid="chat-user">
              {m.text}
            </div>
          ) : (
            <div key={m.id} className="mr-2 space-y-1.5 text-[12.5px] leading-snug" data-testid="chat-assistant" data-status={m.status}>
              {m.status === 'thinking' ? (
                <div className="flex items-center gap-2 text-ink-3">
                  <span className="h-2 w-2 animate-pulse rounded-full bg-gold" /> {(cjob?.status === 'running' ? cjob.step : job?.step) ?? 'Thinking'}…
                </div>
              ) : (
                <div className={cx('flex gap-1.5', m.status === 'error' ? 'text-rec' : 'text-ink')}>
                  <Bot size={14} className="mt-0.5 shrink-0 text-gold" />
                  <span className="whitespace-pre-wrap">{m.text}</span>
                </div>
              )}
              {m.status === 'pending' && m.prop && (
                <ProposalCard
                  m={m}
                  busy={busy}
                  canReplace={!!m.plan?.replace_last && !!lastApplied(m.id) && canTakeBack(lastApplied(m.id)!.id)}
                  saved={recipes.some((r) => r.data.command === m.prop!.command)}
                  onChange={(prop) => patch(m.id, { prop })}
                  onRefind={() => refind(m)}
                  onApply={(replace) => doApply(m, replace)}
                  onDismiss={() => dismiss(m)}
                  onSaveRecipe={async (name) => {
                    await api.savePreset({ kind: 'recipe', name, data: { command: m.prop!.command, plan: m.prop!.plan } });
                    invalidatePresets('recipe');
                  }}
                />
              )}
              {m.status === 'cleanup' && m.clean && (
                <CleanupCard
                  key={m.id}
                  {...m.clean}
                  onApplied={(s) => patch(m.id, { status: 'applied', summary: `Clean-up: ${s}`, clean: undefined })}
                  onClose={() => setMsgs((all) => all.map((x) => (x.id === m.id && x.status === 'cleanup' ? { ...x, status: 'dismissed' as const, clean: undefined } : x)))}
                />
              )}
              {m.status === 'applied' && (
                <div className="ml-5 flex items-center gap-2 rounded-[6px] bg-payoff/10 px-2 py-1 text-[11px] text-payoff" data-testid="chat-applied">
                  <Check size={12} /> <span className="flex-1">Applied{m.summary ? ` · ${m.summary}` : ''}</span>
                  {canTakeBack(m.id) && (
                    <button onClick={() => takeBack(m)} className="flex items-center gap-1 text-ink-3 hover:text-ink" title="Take this change back">
                      <Undo2 size={11} /> Undo
                    </button>
                  )}
                </div>
              )}
              {m.status === 'dismissed' && m.plan && !m.plan.ask && <div className="ml-5 text-[11px] text-ink-3">{m.summary ?? 'Not applied'}</div>}
            </div>
          ),
        )}
      </div>

      {info && (
        <p className="mx-2 mb-1 flex items-center gap-2 rounded-[6px] bg-payoff/10 px-2 py-1 text-[12px] text-payoff" data-testid="command-info">
          <span className="flex-1">{info}</span>
          <button onClick={() => setInfo(null)} className="text-ink-3 hover:text-ink">
            <X size={12} />
          </button>
        </p>
      )}
      {recipes.length > 0 && !running && (
        <div className="flex flex-wrap items-center gap-1 px-2 pb-1 text-[11px]" data-testid="recipes">
          {recipes.map((r) => (
            <button
              key={r.id}
              onClick={() => send({ command: r.data.command, plan: r.data.plan as unknown as EditPlan })}
              className="flex h-6 items-center gap-1 rounded-[6px] bg-raised px-2 text-ink-2 hover:text-gold"
              title={`Runs “${r.data.command}” again on this timeline, no AI planning needed`}
            >
              <Sparkles size={10} /> {r.name}
            </button>
          ))}
        </div>
      )}
      <form
        className="shrink-0 border-t border-line p-2"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <div className="field flex items-end gap-1.5 px-2 py-1.5 focus-within:border-gold">
          <textarea
            ref={input}
            value={text}
            rows={Math.min(5, Math.max(2, text.split('\n').length))}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                send();
              }
            }}
            placeholder={running ? 'Working on it…' : 'Ask or tell ARK what to do…'}
            className="min-h-0 flex-1 resize-none bg-transparent text-[13px] leading-snug outline-none placeholder:text-ink-3"
            aria-label="Message the AI editor"
            data-testid="chat-input"
          />
          <button disabled={running || !text.trim()} className="btn-gold grid h-8 w-8 shrink-0 place-items-center rounded-[7px] disabled:opacity-40" title="Send (Enter)" data-testid="chat-send">
            <SendHorizontal size={15} />
          </button>
        </div>
        <div className="mt-1.5 flex items-center gap-1.5">
          <button type="button" disabled={running || cjob?.status === 'running'} onClick={quickClean} className="flex h-7 items-center gap-1 rounded-[6px] px-2 text-[11px] text-ink-2 hover:bg-raised hover:text-ink" title="Cut dead air and filler words from the main video (no AI planning needed)">
            <Scissors size={12} /> Clean up
          </button>
          <span className="ml-auto text-[10px] text-ink-3">Enter to send · Shift+Enter new line</span>
        </div>
      </form>
    </div>
  );
}

/** The review card for a plan: moments to tick, region to draw, then Apply. */
function ProposalCard({
  m,
  busy,
  canReplace,
  saved,
  onChange,
  onRefind,
  onApply,
  onDismiss,
  onSaveRecipe,
}: {
  m: ChatMsg;
  busy: boolean;
  canReplace: boolean;
  saved: boolean;
  onChange(p: Proposal): void;
  onRefind(): void;
  onApply(replace: boolean): void;
  onDismiss(): void;
  onSaveRecipe(name: string): Promise<void>;
}) {
  const prop = m.prop!;
  const region = useFxUi((s) => s.region);
  const drawing = useFxUi((s) => s.drawing);
  const [replace, setReplace] = useState(true);
  const pickedCount = prop.moments.filter((_, i) => prop.picked[i]).length;
  const moments = needsMoments(prop.plan);
  const tracked = prop.moments.filter((x, i) => prop.picked[i] && x.track?.length).length;
  const needsRegion = prop.plan.actions.some((a) => a.at_region) && (prop.plan.needs_region || (!!prop.plan.target_object && tracked < pickedCount));
  return (
    <div className="ml-5 space-y-2 rounded-[8px] border border-gold/50 bg-gold/5 p-2 text-[12px]" data-testid="chat-proposal">
      <div>
        <div className="font-semibold text-ink">{prop.plan.understood}</div>
        <div className="mt-0.5 text-[11px] text-ink-3">
          {prop.plan.actions.map((a) => a.type).join(' + ')} · trigger: {prop.plan.trigger.kind}
          {prop.plan.trigger.phrase ? ` “${prop.plan.trigger.phrase}”` : ''}
          {prop.plan.trigger.kind === 'phrase' && ` (transcript: ${prop.wordsSource})`}
        </div>
      </div>
      {prop.plan.notes.map((n, i) => (
        <p key={i} className="rounded-[5px] bg-panel px-2 py-1 text-gold">
          {n}
        </p>
      ))}

      {needsRegion && (
        <div className={cx('flex items-center gap-2 rounded-[6px] px-2 py-1.5', region ? 'bg-payoff/10 text-payoff' : 'bg-rec/10 text-ink')}>
          <Crosshair size={14} />
          <span className="flex-1">{region ? 'Region set on the preview.' : drawing ? `${prop.plan.region_prompt} on the preview (drag on the video).` : prop.plan.region_prompt}</span>
          <Button size="sm" onClick={() => startDrawing(prop.plan.region_prompt)}>
            {region ? 'Redraw' : 'Draw'}
          </Button>
        </div>
      )}

      {prop.patches.length > 0 && (
        <div className="rounded-[6px] bg-payoff/10 px-2 py-1.5 text-payoff" data-testid="patch-summary">
          Changes {prop.patches.length} clip{prop.patches.length === 1 ? '' : 's'}:{' '}
          {[
            prop.patches.some((p) => p.set.crop) && 'crop',
            prop.patches.some((p) => p.set.tf?.scale) && `scale to fill (${prop.patches.find((p) => p.set.tf?.scale)?.set.tf?.scale}×)`,
            prop.patches.some((p) => p.set.color) && 'colour',
            prop.patches.some((p) => p.set.key) && 'green screen removed',
          ]
            .filter(Boolean)
            .join(' + ')}
        </div>
      )}
      {moments && (
        <>
          <div className="flex items-center justify-between">
            <span className="font-semibold">
              {prop.moments.length} moment{prop.moments.length === 1 ? '' : 's'} · {pickedCount} ticked
            </span>
            {refindable(prop.plan) && (
              <button onClick={onRefind} className="flex items-center gap-1 text-ink-3 hover:text-gold" title="Look again (e.g. after dropping more markers with M)">
                <RotateCcw size={12} /> Find again
              </button>
            )}
          </div>
          {prop.grid && prop.density && (
            <div className="flex flex-wrap items-center gap-1 text-[11px]" data-testid="beat-density">
              <span className="text-ink-3">{prop.grid.bpm ? `${prop.grid.bpm} BPM · ` : ''}Cut on:</span>
              {(
                [
                  ['bar', 'bar'],
                  ['2', '2 beats'],
                  ['1', 'beat'],
                  ['half', '½ beat'],
                ] as const
              ).map(([d, l]) => (
                <button
                  key={d}
                  onClick={() => {
                    const tg = prop.plan.trigger;
                    const ms = gridMoments(prop.grid!, d, tg.from ?? 0, tg.to ?? Infinity);
                    onChange({ ...prop, density: d, moments: ms, picked: Object.fromEntries(ms.map((_, i) => [i, true])) });
                  }}
                  className={cx('rounded-[5px] px-1.5 py-0.5', prop.density === d ? 'bg-gold/20 font-semibold text-gold' : 'bg-panel text-ink-2 hover:text-ink')}
                >
                  {l}
                </button>
              ))}
            </div>
          )}
          {prop.plan.target_object && tracked > 0 && (
            <div className="text-[11px] text-payoff">
              Found “{prop.plan.target_object}” at {tracked} of {pickedCount} moment{pickedCount === 1 ? '' : 's'}: the effect follows it
              {prop.moments.some((x) => x.mask) ? ' and tints its outline' : ''} ({[...new Set(prop.moments.map((x) => x.tracker).filter(Boolean))].join(', ')}).
            </div>
          )}
          <div className="grid max-h-[240px] grid-cols-2 gap-1.5 overflow-y-auto pr-1">
            {prop.moments.map((x, i) => (
              <MomentCard
                key={i}
                m={x}
                on={!!prop.picked[i]}
                toggle={(v) => onChange({ ...prop, picked: { ...prop.picked, [i]: v } })}
                jump={() => {
                  setPlaying(false);
                  setPlayhead(Math.max(0, x.t - 0.5));
                }}
              />
            ))}
          </div>
        </>
      )}
      {canReplace && (
        <label className="flex items-center gap-1.5 text-[11px] text-ink-2" data-testid="replace-last">
          <input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} className="accent-[var(--color-gold)]" />
          Replace my previous change (instead of adding on top)
        </label>
      )}
      <div className="flex flex-wrap items-center justify-end gap-1.5">
        {!saved && prop.command && (
          <span className="mr-auto">
            <SaveAs label="Save as recipe" placeholder="Recipe name" initial={prop.plan.understood.split(/[.,:]/)[0].slice(0, 40)} testId="save-recipe" onSave={onSaveRecipe} />
          </span>
        )}
        <Button size="sm" onClick={onDismiss}>
          Dismiss
        </Button>
        <Button
          size="sm"
          variant="gold"
          disabled={busy || (moments && !pickedCount) || (needsRegion && !region)}
          onClick={() => onApply(canReplace && replace)}
          title={needsRegion && !region ? 'Draw the region first' : ''}
          data-testid="chat-apply"
        >
          {busy ? 'Applying…' : moments ? `Apply to ${pickedCount}` : 'Apply'}
        </Button>
      </div>
    </div>
  );
}

function MomentCard({ m, on, toggle, jump }: { m: Moment; on: boolean; toggle(v: boolean): void; jump(): void }) {
  // Boxes nearest the moment itself
  const key = m.track?.length ? [...m.track].sort((a, b) => Math.abs(a.t) - Math.abs(b.t))[0] : null;
  return (
    <div className={cx('overflow-hidden rounded-[6px] border bg-panel', on ? 'border-gold/70' : 'border-line opacity-60')}>
      {m.thumb && (
        <button type="button" onClick={jump} className="relative block w-full" title="Jump there">
          <img src={`/api/media/frame?src=${encodeURIComponent(m.thumb.src)}&t=${m.thumb.t.toFixed(1)}`} alt="" className="aspect-video w-full bg-black object-cover" />
          {key?.boxes.map((b, j) => (
            <span key={j} className="absolute border-2 border-rec" style={{ left: `${b.x * 100}%`, top: `${b.y * 100}%`, width: `${b.w * 100}%`, height: `${b.h * 100}%` }} />
          ))}
        </button>
      )}
      <label className="flex cursor-pointer items-center gap-1.5 px-1.5 py-1">
        <input type="checkbox" checked={on} onChange={(e) => toggle(e.target.checked)} />
        <button type="button" onClick={jump} className="font-mono text-gold hover:underline">
          {fmt(m.t)}
          {m.dur ? `–${fmt(m.t + m.dur)}` : ''}
        </button>
        {m.mask && (
          <span className="rounded bg-payoff/20 px-1 text-[9px] font-bold text-payoff" title={`Shape from ${m.tracker}`}>
            SHAPE
          </span>
        )}
        {m.confidence != null && <span className="ml-auto text-[10px] text-ink-3">{Math.round(m.confidence * 100)}%</span>}
      </label>
      <div className="truncate px-1.5 pb-1 text-[11px] text-ink-2" title={m.label}>
        {m.label}
      </div>
    </div>
  );
}
