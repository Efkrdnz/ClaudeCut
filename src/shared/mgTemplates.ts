/**
 * Built-in motion graphics templates. Each is plain data (see mg.ts) with {{settings}} the Inspector shows as
 * fields. Sizes are fractions of the frame height, so they fit 16:9 and 9:16 alike.
 */
import { MgSchema, type Mg } from './mg';

export interface MgTemplate {
  id: string;
  name: string;
  hint: string;
  duration: number;
  mg: Mg;
}

const STAR: [number, number][] = Array.from({ length: 10 }, (_, i) => {
  const r = i % 2 ? 0.2 : 0.5;
  const a = -Math.PI / 2 + (i * Math.PI) / 5;
  return [+(0.5 + r * Math.cos(a)).toFixed(4), +(0.5 + r * Math.sin(a)).toFixed(4)];
});

const raw: { id: string; name: string; hint: string; duration: number; mg: unknown }[] = [
  {
    id: 'lower-third',
    name: 'Lower third',
    hint: 'Name and role, bar + panel wipe in',
    duration: 5,
    mg: {
      params: { name: 'ALEX RIVERA', role: 'Pro player · Team ARK', accent: '#ffb800' },
      layers: [
        { id: 'bar', type: 'rect', x: 0.05, y: 0.8, anchor: 'left', row: 'r', w: 0.012, h: 0.12, fill: '{{accent}}', in: { type: 'scale-y', dur: 0.3 }, out: { type: 'scale-y', dur: 0.25, delay: 0 } },
        { id: 'panel', type: 'rect', x: 0.05, y: 0.8, anchor: 'left', wrap: ['name', 'role'], pad: 0.026, w: 0.43, h: 0.12, fill: '#0b0d12d9', in: { type: 'wipe-right', dur: 0.45, delay: 0.15 }, out: { type: 'wipe-left', dur: 0.35 } },
        { id: 'name', type: 'text', x: 0.05, y: 0.78, anchor: 'left', row: 'r', col: 'c', gap: 0.032, text: '{{name}}', font: 'Inter ExtraBold', size: 0.05, fill: '#ffffff', in: { type: 'slide-right', dur: 0.4, delay: 0.35, dist: 0.04, by: 'word', stagger: 0.08 }, out: { type: 'fade', dur: 0.2 } },
        { id: 'role', type: 'text', x: 0.05, y: 0.833, anchor: 'left', row: 'r', col: 'c', gap: 0.032, text: '{{role}}', font: 'Inter Bold', size: 0.026, fill: '{{accent}}', upper: true, spacing: 0.08, in: { type: 'fade', dur: 0.4, delay: 0.55 }, out: { type: 'fade', dur: 0.2 } },
      ],
    },
  },
  {
    id: 'title-punch',
    name: 'Title punch',
    hint: 'Big word, letters pop in one by one',
    duration: 2.5,
    mg: {
      params: { title: 'INSANE', accent: '#ff3b3b' },
      layers: [
        { id: 'bar', type: 'rect', x: 0.5, y: 0.585, w: 0.42, h: 0.018, fill: '{{accent}}', in: { type: 'scale-x', dur: 0.35, delay: 0.3 }, out: { type: 'scale-x', dur: 0.2 } },
        {
          id: 'title',
          type: 'text',
          x: 0.5,
          y: 0.5,
          text: '{{title}}',
          font: 'Bangers',
          size: 0.17,
          fill: '#ffffff',
          stroke: { color: '#000000', width: 0.007 },
          shadow: { color: '#000000aa', blur: 0.02, x: 0, y: 0.012 },
          spacing: 0.04,
          in: { type: 'pop', dur: 0.35, by: 'letter', stagger: 0.055 },
          out: { type: 'zoom', dur: 0.22 },
          loop: { type: 'shake', speed: 1, amount: 0.012 },
        },
      ],
    },
  },
  {
    id: 'kill-counter',
    name: 'Kill counter',
    hint: 'Pill with a number that counts up',
    duration: 4,
    mg: {
      params: { label: 'KILLS', kills: '12', accent: '#ff3b3b' },
      layers: [
        { id: 'pill', type: 'rect', x: 0.5, y: 0.1, wrap: ['dot', 'label', 'num'], pad: 0.035, w: 0.36, h: 0.085, radius: 0.0425, fill: '#0b0d12d9', stroke: { color: '{{accent}}', width: 0.005 }, in: { type: 'pop', dur: 0.4 }, out: { type: 'fade', dur: 0.25 } },
        { id: 'dot', type: 'ellipse', x: 0.5, y: 0.1, anchor: 'center', row: 'r', w: 0.022, h: 0.022, fill: '{{accent}}', in: { type: 'pop', dur: 0.3, delay: 0.15 }, out: { type: 'fade', dur: 0.2 }, loop: { type: 'blink', speed: 1.5 } },
        { id: 'label', type: 'text', x: 0.5, y: 0.1, anchor: 'right', row: 'r', gap: 0.018, text: '{{label}}', font: 'Inter ExtraBold', size: 0.036, fill: '#ffffffcc', spacing: 0.06, in: { type: 'fade', dur: 0.3, delay: 0.2 }, out: { type: 'fade', dur: 0.2 } },
        { id: 'num', type: 'text', x: 0.52, y: 0.1, anchor: 'left', row: 'r', gap: 0.022, text: '{n}', font: 'Inter ExtraBold', size: 0.05, fill: '#ffffff', count: { from: 0, to: 12, dur: 1.2, delay: 0.3, param: 'kills' }, in: { type: 'pop', dur: 0.35, delay: 0.25 }, out: { type: 'fade', dur: 0.2 } },
      ],
    },
  },
  {
    id: 'subscribe',
    name: 'Subscribe',
    hint: 'Red button that pops and pulses',
    duration: 4,
    mg: {
      params: { text: 'SUBSCRIBE', color: '#ff0033' },
      layers: [
        { id: 'btn', type: 'rect', x: 0.5, y: 0.84, wrap: ['play', 'txt'], pad: 0.045, w: 0.38, h: 0.09, radius: 0.045, fill: '{{color}}', shadow: { color: '#00000088', blur: 0.03, x: 0, y: 0.01 }, in: { type: 'pop', dur: 0.45 }, out: { type: 'pop', dur: 0.3 }, loop: { type: 'pulse', speed: 1.2, amount: 0.035 } },
        { id: 'play', type: 'poly', x: 0.5, y: 0.84, row: 'r', w: 0.03, h: 0.034, pts: [[0, 0], [1, 0.5], [0, 1]], fill: '#ffffff', anchor: 'center', in: { type: 'pop', dur: 0.4, delay: 0.1 }, out: { type: 'pop', dur: 0.3 }, loop: { type: 'pulse', speed: 1.2, amount: 0.035 } },
        { id: 'txt', type: 'text', x: 0.5, y: 0.842, anchor: 'left', row: 'r', gap: 0.02, text: '{{text}}', font: 'Inter ExtraBold', size: 0.04, fill: '#ffffff', spacing: 0.04, in: { type: 'pop', dur: 0.4, delay: 0.12 }, out: { type: 'pop', dur: 0.3 }, loop: { type: 'pulse', speed: 1.2, amount: 0.035 } },
      ],
    },
  },
  {
    id: 'callout',
    name: 'Callout arrow',
    hint: 'Bouncing arrow with a label',
    duration: 3,
    mg: {
      params: { label: 'ENEMY HERE', accent: '#ffb800' },
      layers: [
        { id: 'box', type: 'rect', x: 0.5, y: 0.28, wrap: ['label'], pad: 0.025, w: 0.3, h: 0.07, radius: 0.012, fill: '{{accent}}', in: { type: 'pop', dur: 0.35 }, out: { type: 'fade', dur: 0.2 }, loop: { type: 'float', speed: 1.4, amount: 0.008 } },
        { id: 'label', type: 'text', x: 0.5, y: 0.281, text: '{{label}}', font: 'Inter ExtraBold', size: 0.034, fill: '#0b0d12', in: { type: 'pop', dur: 0.35, delay: 0.05 }, out: { type: 'fade', dur: 0.2 }, loop: { type: 'float', speed: 1.4, amount: 0.008 } },
        { id: 'arrow', type: 'poly', x: 0.5, y: 0.37, w: 0.07, h: 0.08, pts: [[0.3, 0], [0.7, 0], [0.7, 0.45], [1, 0.45], [0.5, 1], [0, 0.45], [0.3, 0.45]], fill: '{{accent}}', stroke: { color: '#0b0d12', width: 0.004 }, in: { type: 'drop', dur: 0.6, delay: 0.1, dist: 0.08 }, out: { type: 'fade', dur: 0.2 }, loop: { type: 'float', speed: 2, amount: 0.012 } },
      ],
    },
  },
  {
    id: 'clutch',
    name: 'Clutch banner',
    hint: 'Slanted bars slam in, title drops',
    duration: 3,
    mg: {
      params: { title: '1V4 CLUTCH', accent: '#ffb800' },
      layers: [
        { id: 'b1', type: 'poly', x: 0.5, y: 0.47, w: 0.62, h: 0.14, pts: [[0.06, 0], [1, 0], [0.94, 1], [0, 1]], fill: '#0b0d12e6', in: { type: 'slide-right', dur: 0.35, dist: 0.9 }, out: { type: 'slide-right', dur: 0.3, dist: 0.9 } },
        { id: 'b2', type: 'poly', x: 0.5, y: 0.555, w: 0.5, h: 0.03, pts: [[0.04, 0], [1, 0], [0.96, 1], [0, 1]], fill: '{{accent}}', in: { type: 'slide-left', dur: 0.35, delay: 0.08, dist: 0.9 }, out: { type: 'slide-left', dur: 0.3, dist: 0.9 } },
        { id: 'title', type: 'text', x: 0.5, y: 0.47, text: '{{title}}', font: 'Bangers', size: 0.11, fill: '{{accent}}', spacing: 0.03, shadow: { color: '#000000', blur: 0, x: 0.006, y: 0.006 }, in: { type: 'drop', dur: 0.55, delay: 0.25, by: 'letter', stagger: 0.035, dist: 0.12 }, out: { type: 'fade', dur: 0.2 } },
      ],
    },
  },
  {
    id: 'stat-card',
    name: 'Stat card',
    hint: 'Panel with three stats counting up',
    duration: 5,
    mg: {
      params: { title: 'MATCH STATS', kills: '23', deaths: '4', wins: '7', accent: '#3fd07a' },
      layers: [
        { id: 'panel', type: 'rect', x: 0.5, y: 0.5, w: 0.48, h: 0.36, radius: 0.025, fill: '#0b0d12e6', stroke: { color: '#ffffff22', width: 0.003 }, in: { type: 'pop', dur: 0.4 }, out: { type: 'pop', dur: 0.3 } },
        { id: 'title', type: 'text', x: 0.5, y: 0.37, text: '{{title}}', font: 'Inter ExtraBold', size: 0.034, fill: '{{accent}}', spacing: 0.12, in: { type: 'fade', dur: 0.3, delay: 0.2 }, out: { type: 'fade', dur: 0.2 } },
        ...(['KILLS', 'DEATHS', 'WINS'] as const).flatMap((lab, i): object[] => {
          const y = 0.45 + i * 0.075;
          const d = 0.35 + i * 0.15;
          const key = lab.toLowerCase();
          return [
            { id: `l${i}`, type: 'text', x: 0.5, ox: -0.19, y, anchor: 'left', text: lab, font: 'Inter Bold', size: 0.032, fill: '#ffffffb3', spacing: 0.06, in: { type: 'slide-right', dur: 0.35, delay: d, dist: 0.03 }, out: { type: 'fade', dur: 0.2 } },
            { id: `v${i}`, type: 'text', x: 0.5, ox: 0.19, y, anchor: 'right', text: '{n}', font: 'Inter ExtraBold', size: 0.042, fill: '#ffffff', count: { from: 0, to: 10, dur: 1, delay: d, param: key }, in: { type: 'fade', dur: 0.3, delay: d }, out: { type: 'fade', dur: 0.2 } },
          ];
        }),
      ],
    },
  },
  {
    id: 'chapter',
    name: 'Chapter title',
    hint: 'Small label, big title, line wipe',
    duration: 3.5,
    mg: {
      params: { chapter: 'PART 2', title: 'The comeback', accent: '#ffb800' },
      layers: [
        { id: 'ch', type: 'text', x: 0.5, y: 0.42, text: '{{chapter}}', font: 'Inter ExtraBold', size: 0.03, fill: '{{accent}}', spacing: 0.3, in: { type: 'fade', dur: 0.4, by: 'letter', stagger: 0.04 }, out: { type: 'fade', dur: 0.25 } },
        { id: 'line', type: 'rect', x: 0.5, y: 0.455, w: 0.3, h: 0.004, fill: '#ffffff', in: { type: 'scale-x', dur: 0.5, delay: 0.2, ease: 'inOut' }, out: { type: 'scale-x', dur: 0.3 } },
        { id: 'title', type: 'text', x: 0.5, y: 0.51, text: '{{title}}', font: 'DM Serif Display', size: 0.08, fill: '#ffffff', shadow: { color: '#00000099', blur: 0.02, x: 0, y: 0.006 }, in: { type: 'slide-up', dur: 0.5, delay: 0.35, by: 'word', stagger: 0.1, dist: 0.04 }, out: { type: 'fade', dur: 0.3 } },
      ],
    },
  },
  {
    id: 'countdown',
    name: 'Countdown 3-2-1',
    hint: 'Numbers pop one after another',
    duration: 3,
    mg: {
      params: { accent: '#ffffff' },
      layers: [
        { id: 'ring', type: 'ellipse', x: 0.5, y: 0.5, w: 0.3, h: 0.3, stroke: { color: '{{accent}}', width: 0.008 }, in: { type: 'pop', dur: 0.4 }, out: { type: 'zoom', dur: 0.3 }, loop: { type: 'pulse', speed: 1, amount: 0.04 } },
        ...['3', '2', '1'].map((n, i) => ({ id: `n${n}`, type: 'text', x: 0.5, y: 0.505, text: n, font: 'Inter ExtraBold', size: 0.18, fill: '{{accent}}', start: i * 0.9, dur: 0.9, in: { type: 'pop', dur: 0.3 }, out: { type: 'zoom', dur: 0.2 } })),
      ],
    },
  },
  {
    id: 'achievement',
    name: 'Achievement toast',
    hint: 'Slides in from the right with a star',
    duration: 4,
    mg: {
      params: { title: 'First blood', label: 'ACHIEVEMENT UNLOCKED', accent: '#ffb800' },
      layers: [
        { id: 'panel', type: 'rect', x: 0.95, y: 0.12, anchor: 'right', wrap: ['disc', 'label', 'title'], pad: 0.022, w: 0.44, h: 0.11, radius: 0.02, fill: '#111827ee', stroke: { color: '{{accent}}', width: 0.003 }, in: { type: 'slide-left', dur: 0.45, dist: 0.6 }, out: { type: 'slide-right', dur: 0.4, dist: 0.6 } },
        { id: 'disc', type: 'ellipse', x: 0.93, y: 0.12, anchor: 'right', row: 'r', w: 0.075, h: 0.075, fill: '{{accent}}', in: { type: 'pop', dur: 0.4, delay: 0.35 }, out: { type: 'fade', dur: 0.2 } },
        { id: 'star', type: 'poly', x: 0.95, y: 0.12, pin: 'disc', w: 0.05, h: 0.05, pts: STAR, fill: '#111827', in: { type: 'spin', dur: 0.6, delay: 0.4 }, out: { type: 'fade', dur: 0.2 } },
        { id: 'label', type: 'text', x: 0.95, y: 0.1, anchor: 'right', row: 'r', col: 'c', gap: 0.022, text: '{{label}}', font: 'Inter Bold', size: 0.021, fill: '{{accent}}', spacing: 0.08, in: { type: 'fade', dur: 0.3, delay: 0.4 }, out: { type: 'fade', dur: 0.2 } },
        { id: 'title', type: 'text', x: 0.95, y: 0.137, anchor: 'right', row: 'r', col: 'c', gap: 0.022, text: '{{title}}', font: 'Inter ExtraBold', size: 0.036, fill: '#ffffff', in: { type: 'typewriter', dur: 0.5, delay: 0.5 }, out: { type: 'fade', dur: 0.2 } },
      ],
    },
  },
  {
    id: 'follow',
    name: 'Follow handle',
    hint: '@name in a pill, slides up',
    duration: 4,
    mg: {
      params: { handle: '@arkvideo', accent: '#9146ff' },
      layers: [
        { id: 'pill', type: 'rect', x: 0.5, y: 0.88, wrap: ['dot', 'handle'], pad: 0.012, w: 0.4, h: 0.075, radius: 0.0375, fill: '#ffffff', in: { type: 'slide-up', dur: 0.45, dist: 0.15 }, out: { type: 'slide-down', dur: 0.35, dist: 0.15 } },
        { id: 'dot', type: 'ellipse', x: 0.5, y: 0.88, row: 'r', w: 0.055, h: 0.055, fill: '{{accent}}', in: { type: 'pop', dur: 0.35, delay: 0.3 }, out: { type: 'fade', dur: 0.2 } },
        { id: 'handle', type: 'text', x: 0.5, y: 0.881, anchor: 'left', row: 'r', gap: 0.018, text: '{{handle}}', font: 'Inter ExtraBold', size: 0.036, fill: '#0b0d12', in: { type: 'wipe-right', dur: 0.45, delay: 0.3 }, out: { type: 'fade', dur: 0.2 } },
      ],
    },
  },
];

export const MG_TEMPLATES: MgTemplate[] = raw.map((t) => ({ ...t, mg: MgSchema.parse({ ...(t.mg as object), name: t.name, template: t.id }) }));
