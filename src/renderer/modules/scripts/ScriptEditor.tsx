import { useEffect, useMemo, useRef, useState } from 'react';
import * as D from '@radix-ui/react-dialog';
import * as DM from '@radix-ui/react-dropdown-menu';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bookmark, Copy, MoreHorizontal, Sparkles } from 'lucide-react';
import type { Script, VoiceCheckResult } from '@shared/types';
import { VIDEO_TYPES, SLOT_LABEL } from '@shared/types';
import { readTime, sectionCount, shotListSummary, spokenWords } from '@shared/script';
import { api } from '../../lib/api';
import { useUi } from '../../lib/store';
import { setSession } from '../../lib/studio';
import { Button, Chip, cx, Empty, Pill, Select } from '../../ui';
import { SwipeCard } from '../swipe/SwipeCard';
import { AdaptDialog } from './AdaptDialog';
import { ShotPlan } from './ShotPlan';

const FOLDERS = ['Reels / Reel Kits', 'Reels / Drafts', 'Shorts / Tutorials', 'Inbox'];
const QUICK_TAGS = ['music', 'talking head', 'b-roll', 'batch'];

export function ScriptEditor() {
  const { selectedScriptId } = useUi();
  const q = useQuery({ queryKey: ['script', selectedScriptId], queryFn: () => api.script(selectedScriptId!), enabled: !!selectedScriptId, retry: false });
  if (!selectedScriptId) return <Empty title="No script open">Pick one from Scripts, or adapt a swipe to your topic.</Empty>;
  if (q.isError) return <Empty title="Script not found" />;
  if (!q.data) return null;
  return <Editor key={q.data.id} script={q.data} />;
}

function Editor({ script }: { script: Script }) {
  const qc = useQueryClient();
  const { projectId, brandId, selectTimeline, openModule } = useUi();
  const [body, setBody] = useState(script.body);
  const [title, setTitle] = useState(script.title);
  const [tag, setTag] = useState('');
  const [adaptOpen, setAdaptOpen] = useState(false);
  const [promptOpen, setPromptOpen] = useState(false);
  const [voice, setVoice] = useState<VoiceCheckResult | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const ta = useRef<HTMLTextAreaElement>(null);

  // Server copy changed (e.g. after "Rewrite script") → take it.
  useEffect(() => setBody(script.body), [script.body]);
  useEffect(() => setTitle(script.title), [script.title]);

  const patch = useMutation({
    mutationFn: (p: Partial<Script>) => api.patchScript(script.id, p),
    onSuccess: (s) => {
      qc.setQueryData(['script', script.id], s);
      qc.invalidateQueries({ queryKey: ['scripts'] });
    },
  });

  // Autosave body
  useEffect(() => {
    if (body === script.body) return;
    const t = setTimeout(() => patch.mutate({ body }), 600);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [body]);

  const swipe = useQuery({ queryKey: ['swipe', script.swipe_id], queryFn: () => api.swipe(script.swipe_id!), enabled: !!script.swipe_id });
  const hooks = useQuery({ queryKey: ['hooks', script.brand_id ?? brandId], queryFn: () => api.hooks(script.brand_id ?? brandId) });
  const swipes = useQuery({ queryKey: ['swipes', null, ''], queryFn: () => api.swipes(null, ''), enabled: !script.swipe_id });

  const words = useMemo(() => spokenWords(body), [body]);
  const sections = useMemo(() => sectionCount(body), [body]);
  const badge = VIDEO_TYPES.find((t) => t.id === script.type)?.badge ?? 'REEL';

  const film = useMutation({
    mutationFn: () => api.filmScript(script.id, projectId!),
    onSuccess: (r) => {
      setSession(r.session_id); // the Studio is ready to film this session
      qc.invalidateQueries({ queryKey: ['timelines'] });
      qc.invalidateQueries({ queryKey: ['sessions'] });
      selectTimeline(r.timeline.id);
      openModule('timeline', { besides: useUi.getState().focusedPane });
    },
  });

  const checkVoice = useMutation({
    mutationFn: () => api.voiceCheck(script.brand_id ?? brandId!, body),
    onSuccess: setVoice,
    onSettled: () => qc.invalidateQueries({ queryKey: ['usage'] }),
  });

  const insertAtCursor = (text: string) => {
    const el = ta.current;
    if (!el) return setBody((b) => `${text}\n${b}`);
    const { selectionStart: a, selectionEnd: b } = el;
    const next = body.slice(0, a) + text + body.slice(b);
    setBody(next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(a + text.length, a + text.length);
    });
  };

  const saveSelectionAsHook = async () => {
    const el = ta.current;
    const sel = el ? body.slice(el.selectionStart, el.selectionEnd).trim() : '';
    if (!sel) return setFlash('Select a line in the script first.');
    await api.saveHook(sel, script.brand_id ?? brandId);
    qc.invalidateQueries({ queryKey: ['hooks'] });
    setFlash('Saved to Hook Bank.');
  };
  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(null), 2500);
    return () => clearTimeout(t);
  }, [flash]);

  const jumpToShot = (index: number) => {
    const el = ta.current;
    if (!el) return;
    const m = new RegExp(`^##\\s+Shot\\s+${index}\\b.*$`, 'm').exec(body);
    if (!m) return;
    const lineEnd = m.index + m[0].length + 1;
    el.focus();
    el.setSelectionRange(lineEnd, lineEnd);
    const lh = parseFloat(getComputedStyle(el).lineHeight) || 22;
    el.scrollTop = body.slice(0, m.index).split('\n').length * lh - 40;
  };

  const addTag = (t: string) => {
    const v = t.trim().toLowerCase();
    if (v && !script.tags.includes(v)) patch.mutate({ tags: [...script.tags, v] });
    setTag('');
  };

  const item = 'cursor-pointer rounded-[6px] px-2.5 py-1.5 text-[13px] outline-none data-[highlighted]:bg-raised';
  const brandForVoice = script.brand_id ?? brandId;

  return (
    <div className="h-full space-y-3 overflow-y-auto p-3">
      {/* Title */}
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 shrink-0 rounded-[5px] bg-rec px-2 py-1 text-[11px] font-bold tracking-wide text-white">{badge}</span>
        <div className="min-w-0 flex-1 text-[19px] font-semibold leading-tight">
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={() => title.trim() && title !== script.title && patch.mutate({ title: title.trim() })}
            className="w-full bg-transparent outline-none focus:underline"
            aria-label="Script title"
          />
          <span className="text-[13px] font-normal text-ink-3">kit {script.kit_id}</span>
        </div>
      </div>

      <div className="flex gap-2">
        <Button variant="gold" className="w-[130px]" onClick={() => setPromptOpen(true)}>
          Prompt
        </Button>
        <DM.Root>
          <DM.Trigger asChild>
            <Button>
              <MoreHorizontal size={15} /> More
            </Button>
          </DM.Trigger>
          <DM.Portal>
            <DM.Content align="start" sideOffset={4} className="z-50 min-w-[220px] rounded-[8px] border border-line bg-panel p-1 shadow-xl">
              <DM.Item className={item} disabled={!script.swipe_id} onSelect={() => setAdaptOpen(true)}>
                Rewrite from swipe (Adapt to my topic)
              </DM.Item>
              <DM.Item className={cx(item, !brandForVoice && 'opacity-40')} disabled={!brandForVoice || !words} onSelect={() => checkVoice.mutate()}>
                Check Against Voice
              </DM.Item>
              <DM.Item className={item} onSelect={() => api.duplicateScript(script.id).then(() => qc.invalidateQueries({ queryKey: ['scripts'] }))}>
                Duplicate
              </DM.Item>
              <DM.Item
                className={cx(item, 'text-rec')}
                onSelect={() =>
                  confirm(`Delete “${script.title}”?`) &&
                  api.deleteScript(script.id).then(() => {
                    useUi.getState().selectScript(null);
                    qc.invalidateQueries({ queryKey: ['scripts'] });
                  })
                }
              >
                Delete
              </DM.Item>
            </DM.Content>
          </DM.Portal>
        </DM.Root>
        {checkVoice.isPending && <span className="self-center text-[12px] text-ink-3">Checking voice with Claude…</span>}
        {flash && <span className="self-center text-[12px] text-gold">{flash}</span>}
      </div>

      {/* Film This Reel */}
      <div>
        <button
          onClick={() => film.mutate()}
          disabled={!projectId || film.isPending}
          className="btn-gold h-14 w-full rounded-[8px] text-[17px] tracking-wide disabled:opacity-60"
        >
          {film.isPending ? 'Creating session…' : 'Film This Reel'}
        </button>
        <p className="mt-1.5 text-[12px] text-ink-3">Makes a session named after this script. Takes you to its Main timeline.</p>
        {film.error && <p className="text-[12px] text-rec">{(film.error as Error).message}</p>}
      </div>

      {/* Tags, Save For Later, Folder */}
      <div className="flex flex-wrap items-center gap-1.5">
        {script.tags.map((t) => (
          <Chip key={t} onRemove={() => patch.mutate({ tags: script.tags.filter((x) => x !== t) })}>
            {t}
          </Chip>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" className={cx('h-9', script.saved_for_later && 'text-gold')} onClick={() => patch.mutate({ saved_for_later: !script.saved_for_later })}>
          <Bookmark size={14} fill={script.saved_for_later ? 'currentColor' : 'none'} /> {script.saved_for_later ? 'Saved' : 'Save For Later'}
        </Button>
        <span className="text-[12px] text-ink-3">Folder</span>
        <Select className="w-[170px]" value={script.folder} onChange={(e) => patch.mutate({ folder: e.target.value })}>
          {[...new Set([script.folder, ...FOLDERS])].map((f) => (
            <option key={f}>{f}</option>
          ))}
        </Select>
        <form
          className="flex min-w-[220px] flex-1 gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            addTag(tag);
          }}
        >
          <input value={tag} onChange={(e) => setTag(e.target.value)} placeholder="Add a tag, e.g. music" className="field h-9 min-w-0 flex-1 px-2.5 text-[13px]" />
          <Button type="submit">Add</Button>
        </form>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {QUICK_TAGS.map((t) => (
          <button
            key={t}
            onClick={() => addTag(t)}
            disabled={script.tags.includes(t)}
            className="btn-dark h-8 rounded-[7px] px-2.5 text-[12px] text-ink-2 disabled:opacity-40"
          >
            + {t}
          </button>
        ))}
      </div>

      {/* Video type / WPM / Hook Bank */}
      <div className="grid grid-cols-[1fr_110px_1.3fr] gap-2.5">
        <label className="block space-y-1">
          <span className="text-[12px] text-ink-2">Video Type</span>
          <Select value={script.type} onChange={(e) => patch.mutate({ type: e.target.value as Script['type'] })}>
            {VIDEO_TYPES.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label}
              </option>
            ))}
          </Select>
        </label>
        <label className="block space-y-1">
          <span className="text-[12px] text-ink-2">Words Per Minute</span>
          <input
            type="number"
            min={60}
            max={400}
            key={script.wpm}
            defaultValue={script.wpm}
            onBlur={(e) => {
              const v = Math.round(Number(e.target.value));
              if (v >= 60 && v <= 400 && v !== script.wpm) patch.mutate({ wpm: v });
            }}
            className="field h-9 w-full px-2.5 text-[13px] font-medium"
          />
        </label>
        <label className="block space-y-1">
          <span className="flex justify-between text-[12px] text-ink-2">
            Hook Bank
            <button type="button" onClick={saveSelectionAsHook} className="text-[11px] text-ink-3 hover:text-gold">
              + save selection
            </button>
          </span>
          <Select
            value=""
            onChange={(e) => {
              const h = hooks.data?.find((x) => x.id === e.target.value);
              if (h) insertAtCursor(h.text);
            }}
          >
            <option value="">Pick a hook to insert</option>
            {(['saved', 'ai', 'swipe'] as const).map((src) => {
              const list = (hooks.data ?? []).filter((h) => h.source === src);
              if (!list.length) return null;
              return (
                <optgroup key={src} label={src === 'saved' ? 'Saved hooks' : src === 'ai' ? 'Claude’s alternatives' : 'From swipes'}>
                  {list.map((h) => (
                    <option key={h.id} value={h.id}>
                      {h.text.length > 70 ? h.text.slice(0, 70) + '…' : h.text}
                    </option>
                  ))}
                </optgroup>
              );
            })}
          </Select>
        </label>
      </div>

      <div className="flex flex-wrap gap-1.5">
        <Pill>{words} words</Pill>
        <Pill>
          <span className="font-mono text-ink">{readTime(words, script.wpm)}</span>&nbsp;read time at {script.wpm} wpm
        </Pill>
        <Pill>{sections} sections</Pill>
        {swipe.data?.stats && (() => {
          const st = swipe.data.stats;
          const off = Math.abs((words / script.wpm) * 60 - st.duration) > st.duration * 0.2;
          const pace = Math.round(st.wordsPerSec * 60);
          return (
            <>
              <Pill tone={off ? 'warn' : undefined}>swipe runs {Math.round(st.duration)} s</Pill>
              {off && pace >= 60 && pace <= 400 && pace !== script.wpm && (
                <Button size="sm" className="h-7" title={`The swipe speaks at about ${pace} words per minute`} onClick={() => patch.mutate({ wpm: pace })}>
                  Match pace ({pace} wpm)
                </Button>
              )}
            </>
          );
        })()}
        {patch.isPending && <span className="self-center text-[11px] text-ink-3">saving…</span>}
      </div>

      {/* Body */}
      <textarea
        ref={ta}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        placeholder={'Write the script. Use "## " headings for sections, e.g.\n## Shot 1 · Hook\nStop using Claude like Google.'}
        className="field min-h-[260px] w-full resize-y p-3 text-[14px] leading-[22px]"
        style={{ height: Math.min(640, Math.max(260, body.split('\n').length * 22 + 30)) }}
        aria-label="Script body"
      />

      {script.shot_list && (
        <ShotPlan plan={script.shot_list} body={body} wpm={script.wpm} summary={shotListSummary(script.shot_list, SLOT_LABEL)} onJump={jumpToShot} />
      )}
      {!!script.meta.warnings?.length && <p className="text-[12px] text-gold">Budget notes from generation: {script.meta.warnings.join('; ')}</p>}

      {/* Swipe Reference */}
      {swipe.data?.status === 'ready' ? (
        <div className="space-y-2">
          <SwipeCard swipe={swipe.data} />
          <Button variant="dark" onClick={() => setAdaptOpen(true)}>
            <Sparkles size={14} className="text-gold" /> Rewrite from this swipe
          </Button>
        </div>
      ) : !script.swipe_id ? (
        <div className="rounded-[10px] border border-dashed border-line p-3">
          <div className="mb-2 text-[13px] font-semibold">Swipe Reference</div>
          <div className="flex gap-2">
            <Select className="flex-1" value="" onChange={(e) => e.target.value && patch.mutate({ swipe_id: e.target.value })}>
              <option value="">Link a swipe to keep its structure…</option>
              {(swipes.data ?? [])
                .filter((s) => s.status === 'ready')
                .map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.title} (kit {s.kit_id})
                  </option>
                ))}
            </Select>
          </div>
        </div>
      ) : null}

      <AdaptDialog open={adaptOpen} onOpenChange={setAdaptOpen} swipeId={script.swipe_id} scriptId={script.id} defaultTopic={script.topic ?? script.title} />
      <PromptDialog open={promptOpen} onOpenChange={setPromptOpen} script={script} body={body} />
      <VoiceDialog result={voice} onClose={() => setVoice(null)} body={body} onApply={(o, n) => setBody((b) => b.replace(o, n))} />
    </div>
  );
}

function PromptDialog({ open, onOpenChange, script, body }: { open: boolean; onOpenChange(o: boolean): void; script: Script; body: string }) {
  const [tab, setTab] = useState<'source' | 'handoff'>(script.meta.prompt ? 'source' : 'handoff');
  // Hand-off prompt: paste into Claude / HeyGen / a teleprompter.
  const handoff = [
    `Script: ${script.title} (kit ${script.kit_id})`,
    script.topic && `Topic: ${script.topic}`,
    script.shot_list && shotListSummary(script.shot_list, SLOT_LABEL),
    '',
    body,
    '',
    script.shot_list &&
      'Per-shot direction:\n' +
        script.shot_list
          .map((p) => `- Shot ${p.index} (${SLOT_LABEL[p.slot]}, ${p.duration.toFixed(1)} s): ${p.visual || '—'}${p.on_screen_text ? ` | on screen: "${p.on_screen_text}"` : ''}`)
          .join('\n'),
  ]
    .filter((x): x is string => typeof x === 'string')
    .join('\n');
  const text = tab === 'source' ? script.meta.prompt ?? '' : handoff;
  return (
    <D.Root open={open} onOpenChange={onOpenChange}>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-50 bg-black/60" />
        <D.Content className="fixed left-1/2 top-1/2 z-50 flex max-h-[85vh] w-[720px] max-w-[94vw] -translate-x-1/2 -translate-y-1/2 flex-col rounded-[12px] border border-line bg-panel p-5 shadow-2xl">
          <D.Title className="text-[16px] font-semibold">Prompt</D.Title>
          <D.Description className="mt-1 text-[12px] text-ink-3">
            Copy the generation prompt, or a hand-off prompt with script and shot directions for Claude, HeyGen or an editor.
          </D.Description>
          <div className="mt-3 flex gap-1.5">
            <Button size="sm" variant={tab === 'source' ? 'gold' : 'dark'} disabled={!script.meta.prompt} onClick={() => setTab('source')}>
              Generation prompt
            </Button>
            <Button size="sm" variant={tab === 'handoff' ? 'gold' : 'dark'} onClick={() => setTab('handoff')}>
              Hand-off prompt
            </Button>
            <div className="flex-1" />
            <Button size="sm" onClick={() => navigator.clipboard.writeText(text)}>
              <Copy size={13} /> Copy
            </Button>
          </div>
          <pre className="mt-3 min-h-0 flex-1 overflow-auto whitespace-pre-wrap rounded-[8px] border border-line bg-panel-2 p-3 font-mono text-[11.5px] leading-relaxed text-ink-2">
            {text}
          </pre>
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}

function VoiceDialog({ result, onClose, body, onApply }: { result: VoiceCheckResult | null; onClose(): void; body: string; onApply(o: string, n: string): void }) {
  return (
    <D.Root open={!!result} onOpenChange={(o) => !o && onClose()}>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-50 bg-black/60" />
        <D.Content className="fixed left-1/2 top-1/2 z-50 max-h-[85vh] w-[560px] max-w-[94vw] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-[12px] border border-line bg-panel p-5 shadow-2xl">
          <D.Title className="text-[16px] font-semibold">Voice check: {result?.score}/100</D.Title>
          <D.Description className="mt-1 text-[13px] text-ink-2">{result?.summary}</D.Description>
          <div className="mt-3 space-y-2">
            {result?.rewrites.map((w, i) => (
              <div key={i} className="rounded-[8px] border border-line bg-panel-2 p-2.5 text-[12px]">
                <p className="text-ink-3 line-through">{w.original}</p>
                <p className="mt-1 text-ink">{w.rewrite}</p>
                <div className="mt-1.5 flex items-center justify-between gap-2">
                  <span className="text-ink-3">{w.reason}</span>
                  <Button size="sm" disabled={!body.includes(w.original)} onClick={() => onApply(w.original, w.rewrite)}>
                    {body.includes(w.original) ? 'Apply' : 'Applied'}
                  </Button>
                </div>
              </div>
            ))}
          </div>
          <div className="mt-4 flex justify-end">
            <D.Close asChild>
              <Button>Done</Button>
            </D.Close>
          </div>
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}
