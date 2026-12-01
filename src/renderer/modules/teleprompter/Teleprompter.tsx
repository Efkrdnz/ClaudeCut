import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ExternalLink, FlipHorizontal2, Maximize2, Minus, Pause, Play, Plus, RotateCcw, Type } from 'lucide-react';
import type { PlannedShot } from '@shared/types';
import { ROLE_LABEL, SLOT_LABEL } from '@shared/types';
import { parseSections } from '@shared/script';
import { api } from '../../lib/api';
import { prompterChannel, type PrompterMsg } from '../../lib/studio';
import { cx, Empty } from '../../ui';
import { ROLE_COLOR } from '../swipe/PhaseBar';

const READ_LINE = 0.33; // reading line, as a fraction of the viewport height

const pref = <T,>(k: string, d: T): T => {
  try {
    const v = localStorage.getItem(`ark.prompter.${k}`);
    return v == null ? d : (JSON.parse(v) as T);
  } catch {
    return d;
  }
};
const savePref = (k: string, v: unknown) => {
  try {
    localStorage.setItem(`ark.prompter.${k}`, JSON.stringify(v));
  } catch {
    /* ignore */
  }
};

export function openPrompterWindow(scriptId: string) {
  const url = `${location.pathname}#prompter=${scriptId}`;
  window.open(url, 'ark-prompter', 'popup,width=1280,height=800');
}

interface Block {
  key: string;
  shot: number | null;
  plan: PlannedShot | null;
  text: string;
  words: number;
  heading: string;
}

/**
 * Shot-aware teleprompter. Scroll speed follows each section's own word count at the script's
 * WPM, so silent b-roll beats and short punchy lines get the timing the swipe had.
 */
export function Teleprompter({ scriptId, standalone = false }: { scriptId: string | null; standalone?: boolean }) {
  const { data: script } = useQuery({ queryKey: ['script', scriptId], queryFn: () => api.script(scriptId!), enabled: !!scriptId });
  const scroller = useRef<HTMLDivElement>(null);
  const blockRefs = useRef<(HTMLDivElement | null)[]>([]);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(() => pref('speed', 1));
  const [font, setFont] = useState(() => pref(standalone ? 'font' : 'fontPane', standalone ? 56 : 28));
  const [mirror, setMirror] = useState(() => pref('mirror', false));
  const [follow, setFollow] = useState(() => pref('follow', true));
  const [current, setCurrent] = useState(0);
  const [countdown, setCountdown] = useState(0);
  const [recOn, setRecOn] = useState(false);
  const [boxH, setBoxH] = useState(600);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBoxH(el.clientHeight));
    ro.observe(el);
    return () => ro.disconnect();
  });

  useEffect(() => savePref('speed', speed), [speed]);
  useEffect(() => savePref(standalone ? 'font' : 'fontPane', font), [font, standalone]);
  useEffect(() => savePref('mirror', mirror), [mirror]);
  useEffect(() => savePref('follow', follow), [follow]);

  const blocks: Block[] = useMemo(() => {
    if (!script) return [];
    const plan = new Map((script.shot_list ?? []).map((p) => [p.index, p]));
    return parseSections(script.body).map((s, i) => ({
      key: `${i}-${s.heading}`,
      shot: s.shotIndex,
      plan: s.shotIndex != null ? plan.get(s.shotIndex) ?? null : null,
      text: s.text,
      words: s.words,
      heading: s.heading,
    }));
  }, [script]);

  const wpm = script?.wpm ?? 184;

  // Tell the Studio a prompter is loaded (preflight "prompter ready").
  useEffect(() => {
    if (script) prompterChannel.postMessage({ type: 'ready', scriptId: script.id } satisfies PrompterMsg);
  }, [script]);

  const currentRef = useRef(0);
  const updateCurrent = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    const line = el.scrollTop + el.clientHeight * READ_LINE;
    let idx = 0;
    blockRefs.current.forEach((b, i) => {
      if (b && b.offsetTop <= line + 1) idx = i;
    });
    if (idx !== currentRef.current) {
      currentRef.current = idx;
      setCurrent(idx);
      const shot = blocks[idx]?.shot;
      if (shot != null) prompterChannel.postMessage({ type: 'shot', shot } satisfies PrompterMsg);
    }
  }, [blocks]);

  // Scroll loop
  const playRef = useRef(playing);
  const speedRef = useRef(speed);
  playRef.current = playing;
  speedRef.current = speed;
  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    let carry = 0;
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      const el = scroller.current;
      if (!el || !playRef.current) return;
      const b = blocks[currentRef.current];
      const node = blockRefs.current[currentRef.current];
      if (!b || !node) return;
      const secs = b.words > 0 ? b.words / (wpm / 60) : Math.max(0.6, b.plan?.duration ?? 1.5);
      const pxPerSec = (node.offsetHeight / secs) * speedRef.current;
      carry += pxPerSec * dt;
      const whole = Math.floor(carry);
      if (whole) {
        el.scrollTop += whole;
        carry -= whole;
      }
      if (el.scrollTop + el.clientHeight >= el.scrollHeight - 2) setPlaying(false);
      updateCurrent();
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [blocks, wpm, updateCurrent]);

  const jumpToRef = useRef<(i: number) => void>(() => {});
  const jumpTo = (i: number) => {
    const el = scroller.current;
    const node = blockRefs.current[Math.max(0, Math.min(blocks.length - 1, i))];
    if (!el || !node) return;
    el.scrollTop = node.offsetTop - el.clientHeight * READ_LINE;
    updateCurrent();
  };
  jumpToRef.current = jumpTo;

  const blocksRef = useRef(blocks);
  blocksRef.current = blocks;
  const startWithCountdown = useCallback(() => {
    const el = scroller.current;
    // Parked at the end from a previous take → start again from the top.
    if (el && el.scrollTop + el.clientHeight >= el.scrollHeight - 4) jumpToRef.current(0);
    setCountdown(3);
    let n = 3;
    const t = setInterval(() => {
      n -= 1;
      setCountdown(n);
      if (n <= 0) {
        clearInterval(t);
        setPlaying(true);
        // The shot we start on gets a marker too (later shots are marked as they are reached).
        const shot = blocksRef.current[currentRef.current]?.shot;
        if (shot != null) prompterChannel.postMessage({ type: 'shot', shot });
      }
    }, 700);
  }, []);

  // Recorder link
  useEffect(
    () =>
      prompterChannel.listen((m) => {
        if (m.type === 'ping' && script) prompterChannel.postMessage({ type: 'ready', scriptId: script.id });
        if (m.type === 'rec') {
          setRecOn(m.on);
          if (!follow) return;
          if (m.on) startWithCountdown();
          else setPlaying(false);
        }
        if (m.type === 'load' && standalone && m.scriptId !== scriptId) location.hash = `prompter=${m.scriptId}`;
      }),
    [script, follow, standalone, scriptId, startWithCountdown],
  );

  // Keyboard + foot pedal (pedals usually send PageUp/PageDown, arrows or B)
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!standalone && !rootRef.current?.contains(document.activeElement)) return;
      if ((e.target as HTMLElement)?.tagName === 'INPUT' || (e.target as HTMLElement)?.tagName === 'TEXTAREA') return;
      const k = e.key;
      if (k === ' ' || k === 'b' || k === 'B' || k === '.') setPlaying((p) => !p);
      else if (k === 'ArrowUp') setSpeed((s) => Math.min(3, Math.round((s + 0.1) * 10) / 10));
      else if (k === 'ArrowDown') setSpeed((s) => Math.max(0.3, Math.round((s - 0.1) * 10) / 10));
      else if (k === 'ArrowRight' || k === 'PageDown') jumpTo(currentRef.current + 1);
      else if (k === 'ArrowLeft' || k === 'PageUp') jumpTo(currentRef.current - 1);
      else if (k === 'Home') jumpTo(0);
      else if (k === 'm' || k === 'M') setMirror((m) => !m);
      else if (k === '+' || k === '=') setFont((f) => Math.min(120, f + 4));
      else if (k === '-') setFont((f) => Math.max(16, f - 4));
      else if (k === 'f' || k === 'F') {
        if (document.fullscreenElement) document.exitFullscreen();
        else rootRef.current?.requestFullscreen();
      } else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [standalone, blocks]);

  if (!scriptId) return <Empty title="Teleprompter">Open a script (or a Film Queue session) to load it here.</Empty>;
  if (!script) return null;

  const cur = blocks[current];
  const nextShot = blocks.slice(current + 1).find((b) => b.plan);
  const shots = blocks.filter((b) => b.shot != null).length;

  return (
    <div ref={rootRef} tabIndex={-1} className={cx('relative flex h-full flex-col bg-black text-white outline-none', standalone && 'h-screen')}>
      {/* Status bar (never mirrored) */}
      <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-white/10 bg-[#0d0f12] px-3 py-2 text-[12px]">
        {cur?.plan ? (
          <span className="flex items-center gap-1.5 whitespace-nowrap font-semibold">
            <span className="h-2.5 w-2.5 rounded-full" style={{ background: ROLE_COLOR[cur.plan.role] }} />
            Shot {cur.shot}/{shots} · {SLOT_LABEL[cur.plan.slot]}
          </span>
        ) : (
          <span className="font-semibold">{script.title}</span>
        )}
        {nextShot?.plan && (
          <span className="whitespace-nowrap text-white/55">
            next: {SLOT_LABEL[nextShot.plan.slot].toLowerCase()} {nextShot.plan.duration.toFixed(1)} s
          </span>
        )}
        <div className="min-w-0 flex-1" />
        {recOn && <span className="rounded bg-rec px-1.5 py-0.5 text-[10px] font-bold">REC</span>}
        <label className="flex items-center gap-1 text-white/60" title="Start/stop scrolling with the recorder">
          <input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} /> follow REC
        </label>
        <IconBtn title="Restart (Home)" onClick={() => jumpTo(0)}>
          <RotateCcw size={14} />
        </IconBtn>
        <IconBtn title="Slower (↓)" onClick={() => setSpeed((s) => Math.max(0.3, Math.round((s - 0.1) * 10) / 10))}>
          <Minus size={14} />
        </IconBtn>
        <span className="w-[54px] text-center font-mono">{speed.toFixed(1)}× </span>
        <IconBtn title="Faster (↑)" onClick={() => setSpeed((s) => Math.min(3, Math.round((s + 0.1) * 10) / 10))}>
          <Plus size={14} />
        </IconBtn>
        <IconBtn title="Text size (+/−)" onClick={() => setFont((f) => (f >= 96 ? 24 : f + 8))}>
          <Type size={14} />
        </IconBtn>
        <IconBtn title="Mirror for beam-splitter glass (M)" active={mirror} onClick={() => setMirror((m) => !m)}>
          <FlipHorizontal2 size={14} />
        </IconBtn>
        {standalone ? (
          <IconBtn title="Full screen (F)" onClick={() => (document.fullscreenElement ? document.exitFullscreen() : rootRef.current?.requestFullscreen())}>
            <Maximize2 size={14} />
          </IconBtn>
        ) : (
          <IconBtn title="Open in its own window (for the prompter monitor)" onClick={() => openPrompterWindow(script.id)}>
            <ExternalLink size={14} />
          </IconBtn>
        )}
        <button onClick={() => setPlaying((p) => !p)} className="btn-gold flex h-7 items-center gap-1 rounded-[6px] px-2.5 text-[12px]" title="Play / pause (Space)">
          {playing ? <Pause size={13} /> : <Play size={13} />} {playing ? 'Pause' : 'Play'}
        </button>
      </div>

      {/* Text */}
      <div className="relative min-h-0 flex-1">
        <div ref={scroller} onScroll={updateCurrent} className="absolute inset-0 overflow-y-auto [scrollbar-width:none]">
          <div
            className="mx-auto max-w-[1100px] px-[6%]"
            style={{ transform: mirror ? 'scaleX(-1)' : undefined, paddingTop: boxH * READ_LINE, paddingBottom: boxH * 0.75, fontSize: font, lineHeight: 1.32 }}
          >
            {blocks.map((b, i) => (
              <div
                key={b.key}
                ref={(el) => {
                  blockRefs.current[i] = el;
                }}
                onClick={() => jumpTo(i)}
                className={cx('cursor-pointer pb-[0.6em] transition-opacity', i === current ? 'opacity-100' : 'opacity-40')}
              >
                {b.plan ? (
                  <div className="mb-[0.15em] flex items-center gap-2 font-sans font-semibold uppercase tracking-wide" style={{ fontSize: Math.max(11, font * 0.28), color: ROLE_COLOR[b.plan.role] }}>
                    Shot {b.shot} · {ROLE_LABEL[b.plan.role]} · {SLOT_LABEL[b.plan.slot]} · {b.plan.duration.toFixed(1)} s
                  </div>
                ) : (
                  b.heading && (
                    <div className="mb-[0.15em] font-semibold uppercase text-gold" style={{ fontSize: Math.max(11, font * 0.28) }}>
                      {b.heading}
                    </div>
                  )
                )}
                {b.text ? (
                  <p className="whitespace-pre-wrap font-semibold">{b.text}</p>
                ) : (
                  <p className="italic text-white/50" style={{ fontSize: font * 0.6 }}>
                    (silent{b.plan?.visual ? `: ${b.plan.visual}` : ''})
                  </p>
                )}
              </div>
            ))}
          </div>
        </div>
        {/* Reading line */}
        <div className="pointer-events-none absolute inset-x-0 border-t border-gold/50" style={{ top: `${READ_LINE * 100}%` }}>
          <span className="absolute -top-[7px] left-1 h-0 w-0 border-y-[7px] border-l-[10px] border-y-transparent border-l-gold" />
        </div>
        {countdown > 0 && (
          <div className="absolute inset-0 grid place-items-center bg-black/60">
            <span className="text-[120px] font-bold text-gold">{countdown}</span>
          </div>
        )}
      </div>
      {standalone && (
        <div className="shrink-0 bg-[#0d0f12] px-3 py-1 text-[11px] text-white/40">
          Space / B: play-pause · ↑↓ speed · ←→ or PageUp/PageDown (foot pedal): previous/next shot · Home: restart · M: mirror · +/−: size · F: full screen
        </div>
      )}
    </div>
  );
}

function IconBtn({ children, onClick, title, active }: { children: React.ReactNode; onClick(): void; title: string; active?: boolean }) {
  return (
    <button title={title} onClick={onClick} className={cx('grid h-7 w-7 place-items-center rounded-[6px] hover:bg-white/10', active ? 'text-gold' : 'text-white/80')}>
      {children}
    </button>
  );
}
