import { useEffect, useState } from 'react';
import { Bot, Crosshair, RotateCcw, Scissors, Sparkles, Wand2, X } from 'lucide-react';
import { DEFAULT_CLEANUP, type CleanupOptions, type SourceInfo } from '@shared/cleanup';
import { CleanupCard } from './CleanupCard';
import { addClips, edlDuration, newId, type Clip } from '@shared/edl';
import { applyAnimations, applyCuts, applyMarkers, applySpeed, applyTransitions, buildFxClips, cutTimes, resolveTrigger, type EditPlan, type Moment } from '@shared/fxbuild';
import { makeSmooth } from '../../lib/flow';
import type { Job } from '@shared/types';
import { api } from '../../lib/api';
import { apply, flushSave, setPlayhead, setPlaying, useEdl } from '../../lib/edlStore';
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

/** "Ask ARK to edit…": Claude plans, you review the moments, apply as one undo step. */
export function CommandBar({ timelineId }: { timelineId: string }) {
  const [text, setText] = useState('');
  const [started, setStarted] = useState<Job | null>(null);
  const [prop, setProp] = useState<Proposal | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [info, setInfo] = useState<string | null>(null);
  const [clean, setClean] = useState<CleanupProp | null>(null);
  const [cleanJob, setCleanJob] = useState<Job | null>(null);
  const job = useJob(started, [['usage']]);
  const cjob = useJob(cleanJob, []);
  const region = useFxUi((s) => s.region);
  const drawing = useFxUi((s) => s.drawing);
  const running = job?.status === 'running';
  const recipes = usePresets('recipe');
  const invalidatePresets = useInvalidatePresets();

  useEffect(() => {
    if (cjob?.status === 'done') {
      const r = cjob.result as { sources: Record<string, SourceInfo>; wordsSource: string };
      setClean({
        title: 'Clean up the main video',
        sources: r.sources,
        wordsSource: r.wordsSource,
        notes: Object.keys(r.sources).length ? [] : ['There is no video on the main picture lane (V1) to clean up.'],
        initial: DEFAULT_CLEANUP,
      });
      setCleanJob(null);
    }
    if (cjob?.status === 'error') setErr(cjob.error ?? 'Clean-up failed');
  }, [cjob?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  const quickClean = async () => {
    const e = useEdl.getState();
    if (!e.live) return;
    setErr(null);
    setProp(null);
    setClean(null);
    try {
      setCleanJob((await api.cleanupSources(e.live)).job);
    } catch (x) {
      setErr((x as Error).message);
    }
  };

  useEffect(() => {
    if (job?.status === 'done') {
      const r = job.result as { plan: EditPlan; moments: Moment[]; wordsSource: string; cleanup?: { sources: Record<string, SourceInfo> }; patches?: { id: string; set: Partial<Clip> }[]; beatGrid?: Grid | null };
      if (r.cleanup) {
        const op = r.plan.operation ?? { type: 'cleanup' };
        setClean({
          title: r.plan.understood,
          sources: r.cleanup.sources,
          wordsSource: r.wordsSource,
          notes: r.plan.notes,
          initial: { silences: !!op.silences, fillers: !!op.fillers, speechOnly: !!op.speech_only, captions: !!op.captions, maxPause: op.max_pause ?? DEFAULT_CLEANUP.maxPause },
        });
        setText('');
        return;
      }
      const tg = r.plan.trigger;
      const density = r.beatGrid && tg.kind === 'audio' && (tg.audio_event === 'beat' || tg.audio_event === 'downbeat') ? (tg.audio_event === 'downbeat' ? 'bar' : tg.every === 2 ? '2' : tg.every && tg.every < 1 ? 'half' : tg.every && tg.every >= 4 ? 'bar' : '1') : null;
      setProp({
        command: started ? text : '',
        plan: r.plan,
        moments: r.moments,
        picked: Object.fromEntries(r.moments.map((_, i) => [i, true])),
        wordsSource: r.wordsSource,
        patches: r.patches ?? [],
        grid: r.beatGrid ?? null,
        density,
      });
      if (r.plan.needs_region && !useFxUi.getState().region) startDrawing(r.plan.region_prompt || 'Drag a box around the target');
    }
    if (job?.status === 'error') setErr(job.error ?? 'The command failed');
  }, [job?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  const send = async (recipe?: { command: string; plan: EditPlan }) => {
    const e = useEdl.getState();
    const command = recipe?.command ?? text.trim();
    if (!e.live || !command) return;
    if (recipe) setText(recipe.command);
    setErr(null);
    setProp(null);
    setClean(null);
    setRegion(null);
    stopDrawing();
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
      });
      setStarted(r.job);
    } catch (x) {
      setErr((x as Error).message);
    }
  };

  // Re-find moments (after dropping more markers, or with the playhead somewhere else)
  const refind = async () => {
    if (!prop || !refindable(prop.plan)) return;
    const e = useEdl.getState().live!;
    const words = prop.plan.trigger.kind === 'phrase' ? (await api.timelineWords(e)).words : [];
    const moments = resolveTrigger(prop.plan.trigger, { words, markers: e.markers, playhead: useEdl.getState().playhead, selection: null, duration: edlDuration(e), cuts: cutTimes(e) });
    setProp({ ...prop, moments, picked: Object.fromEntries(moments.map((_, i) => [i, true])) });
  };

  const doApply = async () => {
    if (!prop) return;
    setBusy(true);
    setErr(null);
    try {
      const icons = await resolveIcons(prop.plan.actions.map((a) => a.icon ?? '').filter(Boolean));
      const e = useEdl.getState().live!;
      const chosen = prop.moments.filter((_, i) => prop.picked[i]);
      const ts = chosen.map((m) => m.t);
      const built = buildFxClips(
        prop.plan,
        chosen.map((m) => ({ t: m.t, dur: m.dur, track: m.track?.length ? m.track : undefined, mask: m.mask })),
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
      if (!built.clips.length && !anim.changed.length && !marks) throw new Error([...built.warnings, ...anim.warnings][0] ?? 'Nothing to add: tick at least one moment.');
      const warns = [...built.warnings, ...anim.warnings];
      apply(
        (x) => ({
          ...step(x).edl,
          decisions: [
            ...x.decisions,
            {
              id: newId(),
              by: 'claude' as const,
              summary: `“${prop.command}”: ${prop.plan.understood} (${ts.length} moment${ts.length === 1 ? '' : 's'}${built.clips.length ? `, ${built.clips.length} clips` : ''}${marks ? `, ${marks} markers` : ''}${anim.changed.length ? `, keyframes on ${anim.changed.length} clip${anim.changed.length === 1 ? '' : 's'}` : ''})${warns.length ? ` · ${warns.join(' ')}` : ''}`,
              clipIds: [...built.clips.map((c) => c.id), ...anim.changed],
              at: new Date().toISOString(),
            },
          ],
        }),
        `AI: ${prop.command.slice(0, 40)}`,
      );
      setProp(null);
      setText('');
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
      setErr((x as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const pickedCount = prop ? prop.moments.filter((_, i) => prop.picked[i]).length : 0;
  const moments = !!prop && needsMoments(prop.plan);
  const tracked = prop ? prop.moments.filter((m, i) => prop.picked[i] && m.track?.length).length : 0;
  const needsRegion = !!prop && prop.plan.actions.some((a) => a.at_region) && (prop.plan.needs_region || (!!prop.plan.target_object && tracked < pickedCount));

  return (
    <div className="space-y-1.5">
      <form
        className="flex gap-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <div className="field flex h-10 flex-1 items-center gap-2 px-3 focus-within:border-gold">
          <Wand2 size={15} className="shrink-0 text-gold" />
          <input
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => e.stopPropagation()}
            list="ark-cmd-examples"
            placeholder='Ask ARK to edit… e.g. every time I say "look at those towers" make them blink red twice'
            className="h-full flex-1 bg-transparent text-[13px] outline-none placeholder:text-ink-3"
            aria-label="Edit command"
          />
          <datalist id="ark-cmd-examples">
            {EXAMPLES.map((x) => (
              <option key={x} value={x} />
            ))}
          </datalist>
        </div>
        <Button variant="gold" className="h-10" disabled={running || !text.trim()}>
          <Sparkles size={14} /> {running ? `${job?.step ?? 'Thinking'}…` : 'Do it'}
        </Button>
        <Button type="button" className="h-10" disabled={cjob?.status === 'running'} onClick={quickClean} title="Cut dead air and filler words from the main video (no AI planning needed)">
          <Scissors size={14} /> {cjob?.status === 'running' ? `${cjob.step}…` : 'Clean up'}
        </Button>
      </form>
      {recipes.length > 0 && !prop && !running && (
        <div className="flex flex-wrap items-center gap-1 text-[11px]" data-testid="recipes">
          <span className="text-ink-3">Recipes:</span>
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
      {err && <p className="rounded-[6px] border border-rec/50 bg-rec/10 px-2 py-1 text-[12px] text-rec">{err}</p>}
      {info && (
        <p className="flex items-center gap-2 rounded-[6px] bg-payoff/10 px-2 py-1 text-[12px] text-payoff" data-testid="command-info">
          <span className="flex-1">{info}</span>
          <button onClick={() => setInfo(null)} className="text-ink-3 hover:text-ink">
            <X size={12} />
          </button>
        </p>
      )}
      {clean && <CleanupCard key={clean.title + Object.keys(clean.sources).join()} {...clean} onClose={() => setClean(null)} />}

      {prop && (
        <div className="space-y-2 rounded-[8px] border border-gold/50 bg-gold/5 p-2.5 text-[12px]">
          <div className="flex items-start gap-2">
            <Bot size={15} className="mt-0.5 shrink-0 text-gold" />
            <div className="flex-1">
              <div className="text-[13px] font-semibold text-ink">{prop.plan.understood}</div>
              <div className="mt-0.5 text-ink-3">
                {prop.plan.actions.map((a) => a.type).join(' + ')} · trigger: {prop.plan.trigger.kind}
                {prop.plan.trigger.phrase ? ` “${prop.plan.trigger.phrase}”` : ''}
                {prop.plan.trigger.kind === 'phrase' && ` (transcript: ${prop.wordsSource})`}
              </div>
            </div>
            <button onClick={() => (setProp(null), setRegion(null), stopDrawing())} className="text-ink-3 hover:text-ink" title="Discard">
              <X size={15} />
            </button>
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
                {region ? 'Redraw' : 'Draw region'}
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
                  {prop.moments.length} moment{prop.moments.length === 1 ? '' : 's'} found · {pickedCount} selected
                </span>
                {refindable(prop.plan) && (
                  <button onClick={refind} className="flex items-center gap-1 text-ink-3 hover:text-gold" title="Look again (e.g. after dropping more markers with M)">
                    <RotateCcw size={12} /> Find again
                  </button>
                )}
              </div>
              {prop.grid && prop.density && (
                <div className="flex flex-wrap items-center gap-1 text-[11px]" data-testid="beat-density">
                  <span className="text-ink-3">{prop.grid.bpm ? `${prop.grid.bpm} BPM · ` : ''}Cut on:</span>
                  {(
                    [
                      ['bar', 'every bar'],
                      ['2', 'every 2 beats'],
                      ['1', 'every beat'],
                      ['half', 'every ½ beat'],
                    ] as const
                  ).map(([d, l]) => (
                    <button
                      key={d}
                      onClick={() => {
                        const tg = prop.plan.trigger;
                        const ms = gridMoments(prop.grid!, d, tg.from ?? 0, tg.to ?? Infinity);
                        setProp({ ...prop, density: d, moments: ms, picked: Object.fromEntries(ms.map((_, i) => [i, true])) });
                      }}
                      className={cx('rounded-[5px] px-1.5 py-0.5', prop.density === d ? 'bg-gold/20 font-semibold text-gold' : 'bg-panel text-ink-2 hover:text-ink')}
                    >
                      {l}
                    </button>
                  ))}
                  <span className="text-ink-3">(if the beat feels twice too fast or slow, switch here)</span>
                </div>
              )}
              {prop.plan.target_object && tracked > 0 && (
                <div className="text-[11px] text-payoff">
                  Found “{prop.plan.target_object}” at {tracked} of {pickedCount} moment{pickedCount === 1 ? '' : 's'}: the effect follows it
                  {prop.moments.some((m) => m.mask) ? ' and tints its outline' : ''} ({[...new Set(prop.moments.map((m) => m.tracker).filter(Boolean))].join(', ')}).
                </div>
              )}
            </>
          )}
          {moments && (
            <div className="grid max-h-[210px] grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-1.5 overflow-y-auto pr-1">
              {prop.moments.map((m, i) => (
                <MomentCard
                  key={i}
                  m={m}
                  on={!!prop.picked[i]}
                  toggle={(v) => setProp({ ...prop, picked: { ...prop.picked, [i]: v } })}
                  jump={() => {
                    setPlaying(false);
                    setPlayhead(Math.max(0, m.t - 0.5));
                  }}
                />
              ))}
            </div>
          )}
          <div className="flex items-center justify-end gap-2">
            {!recipes.some((r) => r.data.command === prop.command) && prop.command && (
              <span className="mr-auto">
                <SaveAs
                  label="Save as recipe"
                  placeholder="Recipe name"
                  initial={prop.plan.understood.split(/[.,:]/)[0].slice(0, 40)}
                  testId="save-recipe"
                  onSave={async (name) => {
                    await api.savePreset({ kind: 'recipe', name, data: { command: prop.command, plan: prop.plan } });
                    invalidatePresets('recipe');
                  }}
                />
              </span>
            )}
            <Button size="sm" onClick={() => (setProp(null), setRegion(null), stopDrawing())}>
              Cancel
            </Button>
            <Button size="sm" variant="gold" disabled={busy || (moments && !pickedCount) || (needsRegion && !region)} onClick={doApply} title={needsRegion && !region ? 'Draw the region first' : ''}>
              {busy ? 'Applying…' : moments ? `Apply to ${pickedCount} moment${pickedCount === 1 ? '' : 's'}` : 'Apply'}
            </Button>
          </div>
        </div>
      )}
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
