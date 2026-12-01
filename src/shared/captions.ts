/**
 * Captions and titles → ASS subtitles (burned in at export by libass) and SRT (sidecar file).
 * The preview canvas draws the same layout, so what you see is what exports.
 */
import type { Clip, Edl } from './edl';
import { clipEnd } from './edl';
import { counterValue } from './fx';

export interface CaptionStyle {
  id: string;
  label: string;
  font: string;
  size: number; // px at 1080×1920
  color: string; // base text #rrggbb
  highlight: string; // active word
  outline: number;
  uppercase: boolean;
  y: number; // baseline position, fraction of height
}

export const CAPTION_STYLES: CaptionStyle[] = [
  { id: 'bold-gold', label: 'Bold · gold word', font: 'Inter ExtraBold', size: 78, color: '#ffffff', highlight: '#f5a623', outline: 6, uppercase: false, y: 0.7 },
  { id: 'caps-green', label: 'CAPS · green word', font: 'Inter ExtraBold', size: 72, color: '#ffffff', highlight: '#3ddc57', outline: 6, uppercase: true, y: 0.68 },
  { id: 'clean-white', label: 'Clean white', font: 'Inter Bold', size: 64, color: '#ffffff', highlight: '#ffffff', outline: 4, uppercase: false, y: 0.74 },
];
export const captionStyle = (id: string) => CAPTION_STYLES.find((s) => s.id === id) ?? CAPTION_STYLES[0];

export const TITLE = { font: 'Inter ExtraBold', size: 64, color: '#111111', box: '#ffffff', y: 0.16 };
export const GRAPHIC = { font: 'Inter ExtraBold', size: 48, color: '#ffffff', box: '#e8743b', y: 0.08 };

export interface Word {
  w: string;
  start: number; // absolute timeline seconds
  end: number;
}

/** Group words into caption chunks: ≤ maxWords, break on sentence punctuation or pauses. */
export function chunkWords(words: Word[], maxWords = 3, maxGap = 0.45): Word[][] {
  const out: Word[][] = [];
  let cur: Word[] = [];
  for (const w of words) {
    const prev = cur[cur.length - 1];
    if (cur.length && (cur.length >= maxWords || w.start - prev.end > maxGap || /[.!?]$/.test(prev.w))) {
      out.push(cur);
      cur = [];
    }
    cur.push(w);
  }
  if (cur.length) out.push(cur);
  return out;
}

/** Absolute word timings of a caption clip. */
export const clipWords = (c: Clip): Word[] => (c.words ?? []).map((w) => ({ w: w.w, start: c.start + w.start, end: Math.min(clipEnd(c), c.start + w.end) }));

// ── ASS ──────────────────────────────────────────────────────────────────────
const assColor = (hex: string, alpha = 0) => {
  const h = hex.replace('#', '');
  return `&H${alpha.toString(16).padStart(2, '0')}${h.slice(4, 6)}${h.slice(2, 4)}${h.slice(0, 2)}`.toUpperCase();
};
const assTime = (t: number) => {
  const cs = Math.max(0, Math.round(t * 100));
  const h = Math.floor(cs / 360000);
  const m = Math.floor((cs % 360000) / 6000);
  const s = Math.floor((cs % 6000) / 100);
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}`;
};
const assEsc = (s: string) => s.replace(/\\/g, '\\\\').replace(/\{/g, '(').replace(/\}/g, ')').replace(/\n/g, '\\N');

export function buildAss(e: Edl): string {
  const st = captionStyle(e.captionStyle);
  const W = e.width;
  const H = e.height;
  const lines: string[] = [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${W}`,
    `PlayResY: ${H}`,
    'WrapStyle: 0',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Caption,${st.font},${st.size},${assColor(st.color)},${assColor(st.highlight)},${assColor('#000000')},${assColor('#000000', 0x80)},-1,0,0,0,100,100,0,0,1,${st.outline},2,2,70,70,${Math.round(H * (1 - st.y))},1`,
    `Style: Title,${TITLE.font},${TITLE.size},${assColor(TITLE.color)},${assColor(TITLE.color)},${assColor(TITLE.box)},${assColor(TITLE.box)},-1,0,0,0,100,100,0,0,3,18,0,8,80,80,${Math.round(H * TITLE.y)},1`,
    `Style: Graphic,${GRAPHIC.font},${GRAPHIC.size},${assColor(GRAPHIC.color)},${assColor(GRAPHIC.color)},${assColor(GRAPHIC.box)},${assColor(GRAPHIC.box)},-1,0,0,0,100,100,0,0,3,14,0,8,80,80,${Math.round(H * GRAPHIC.y)},1`,
    `Style: Fx,Inter ExtraBold,80,${assColor('#ffffff')},${assColor('#ffffff')},${assColor('#000000')},${assColor('#000000', 0x80)},-1,0,0,0,100,100,0,0,1,6,2,5,0,0,0,1`,
    `Style: Slot,${TITLE.font},52,${assColor('#ffffff')},${assColor('#ffffff')},${assColor('#1b1f24')},${assColor('#1b1f24')},-1,0,0,0,100,100,0,0,3,40,0,5,90,90,0,1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];
  const hidden = new Set(e.lanes.filter((l) => l.hidden).map((l) => l.id));
  const up = (s: string) => (st.uppercase ? s.toUpperCase() : s);

  for (const c of e.clips) {
    if (hidden.has(c.lane)) continue;
    if (c.lane === 'T1') {
      const words = clipWords(c);
      if (!words.length && c.text) {
        lines.push(`Dialogue: 2,${assTime(c.start)},${assTime(clipEnd(c))},Caption,,0,0,0,,${assEsc(up(c.text))}`);
        continue;
      }
      // One event per active word: whole chunk visible, current word highlighted.
      words.forEach((w, i) => {
        const from = i === 0 ? c.start : w.start;
        const to = i === words.length - 1 ? clipEnd(c) : words[i + 1].start;
        if (to <= from) return;
        const text = words
          .map((x, k) => (k === i && st.highlight !== st.color ? `{\\c${assColor(st.highlight)}}${assEsc(up(x.w))}{\\c${assColor(st.color)}}` : assEsc(up(x.w))))
          .join(' ');
        lines.push(`Dialogue: 2,${assTime(from)},${assTime(to)},Caption,,0,0,0,,${text}`);
      });
    } else if (c.lane === 'T2' && c.text) {
      lines.push(`Dialogue: 3,${assTime(c.start)},${assTime(clipEnd(c))},Title,,0,0,0,,${assEsc(c.text)}`);
    } else if (c.lane === 'G1' && c.text) {
      lines.push(`Dialogue: 4,${assTime(c.start)},${assTime(clipEnd(c))},Graphic,,0,0,0,,${assEsc(c.text)}`);
    } else if (c.lane === 'X1' && c.fx) {
      lines.push(...fxAss(c, W, H));
    } else if (c.lane === 'V2' && c.placeholder && !c.src) {
      // Unfilled b-roll / screen-recording slot: shows what to capture.
      lines.push(`Dialogue: 1,${assTime(c.start)},${assTime(clipEnd(c))},Slot,,0,0,0,,${assEsc(`[ ${c.placeholder} ]`)}`);
    }
  }
  return lines.join('\n') + '\n';
}

// ── Effects text (pop-ups, "+1" labels, counters) ───────────────────────────
const POP = '\\fscx30\\fscy30\\t(0,150,\\fscx115\\fscy115)\\t(150,260,\\fscx100\\fscy100)';
function fxAss(c: Clip, W: number, H: number): string[] {
  const fx = c.fx!;
  const out: string[] = [];
  const a = c.start;
  const b = clipEnd(c);
  const px = (x: number) => Math.round(x * W);
  const py = (y: number) => Math.round(y * H);
  const float = (x: number, y: number) => `\\move(${px(x)},${py(y)},${px(x)},${py(y - Math.min(b - a, 1.2) * 0.07)})\\fad(0,300)`;
  if (fx.type === 'text') {
    const pos = fx.anim === 'float' ? float(fx.x, fx.y) : `\\pos(${px(fx.x)},${py(fx.y)})`;
    const anim = fx.anim === 'none' ? '' : POP;
    out.push(`Dialogue: 6,${assTime(a)},${assTime(b)},Fx,,0,0,0,,{\\an5${pos}\\fs${Math.round(fx.size)}\\c${assColor(fx.color)}${anim}}${assEsc(fx.text)}`);
  } else if (fx.type === 'sticker' && fx.label) {
    const lx = fx.x + fx.size * 0.6;
    const pos = fx.anim === 'float' ? float(lx, fx.y) : `\\pos(${px(lx)},${py(fx.y)})`;
    out.push(`Dialogue: 6,${assTime(a)},${assTime(b)},Fx,,0,0,0,,{\\an4${pos}\\fs${Math.round(fx.size * W * 0.75)}${fx.anim === 'none' ? '' : POP}}${assEsc(fx.label)}`);
  } else if (fx.type === 'counter') {
    // one event per value; each increment pops
    const marks = [0, ...fx.steps.filter((s) => s > 1e-6)].sort((p, q) => p - q);
    const nx = fx.icon ? fx.x + fx.size * 0.65 : fx.x;
    marks.forEach((m, i) => {
      const from = a + m;
      const to = i + 1 < marks.length ? a + marks[i + 1] : b;
      if (to - from < 0.01) return;
      const v = counterValue(fx, m);
      const pop = i === 0 && m === 0 && fx.steps[0] !== 0 ? '' : '\\t(0,120,\\fscx130\\fscy130)\\t(120,240,\\fscx100\\fscy100)';
      out.push(`Dialogue: 6,${assTime(from)},${assTime(to)},Fx,,0,0,0,,{\\an4\\pos(${px(nx)},${py(fx.y)})\\fs${Math.round(fx.size * W * 0.9)}${pop}}${assEsc(`${fx.prefix}${v}`)}`);
    });
  }
  return out;
}

// ── SRT ──────────────────────────────────────────────────────────────────────
const srtTime = (t: number) => {
  const ms = Math.max(0, Math.round(t * 1000));
  const p = (n: number, l = 2) => String(n).padStart(l, '0');
  return `${p(Math.floor(ms / 3600000))}:${p(Math.floor((ms % 3600000) / 60000))}:${p(Math.floor((ms % 60000) / 1000))},${p(ms % 1000, 3)}`;
};

export function buildSrt(e: Edl): string {
  const caps = e.clips.filter((c) => c.lane === 'T1').sort((a, b) => a.start - b.start);
  return caps
    .map((c, i) => {
      const text = c.words?.length ? c.words.map((w) => w.w).join(' ') : c.text ?? '';
      return `${i + 1}\n${srtTime(c.start)} --> ${srtTime(clipEnd(c))}\n${text}\n`;
    })
    .join('\n');
}
