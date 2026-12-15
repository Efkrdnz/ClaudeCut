/**
 * Vision: find visual events in footage and locate objects in frames.
 * Gemini does the seeing. ARK_FAKE_VISION=<json> swaps in scripted results for tests.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createPartFromBase64, createPartFromUri, createUserContent } from '@google/genai';
import { config, readResource } from '../config';
import { geminiAvailable, generate, geminiModel, uploadVideo } from '../ai/gemini';
import { recordUsage } from '../ai/usage';
import { extractFrame, probe } from '../media/ffmpeg';
import { peaks } from '../media/peaks';
import type { Region } from '../../shared/fx';
import { trackAt, type Track } from '../../shared/track';

export interface VisualEvent {
  t: number; // source seconds
  confidence: number;
  description: string;
  box: Region | null;
}

export interface VisionProvider {
  name: string;
  findEvents(file: string, event: string, duration: number): Promise<VisualEvent[]>;
  refine(file: string, event: string, t: number): Promise<number>;
  /** One list of boxes per frame. */
  locate(frames: { file: string; t: number }[], object: string): Promise<Region[][]>;
  /** A short description of what's on screen in one frame. */
  describe?(file: string, t: number): Promise<string>;
}

const box2d = (b: number[] | undefined): Region | null =>
  b && b.length === 4 ? { x: b[1] / 1000, y: b[0] / 1000, w: Math.max(0.005, (b[3] - b[1]) / 1000), h: Math.max(0.005, (b[2] - b[0]) / 1000) } : null;

// ── Gemini ───────────────────────────────────────────────────────────────────
const uploads = new Map<string, { uri: string; mimeType: string; at: number }>();

async function uploaded(file: string) {
  const key = `${file}:${fs.statSync(file).mtimeMs}`;
  const u = uploads.get(key);
  if (u && Date.now() - u.at < 40 * 3600_000) return u; // Gemini keeps files ~48 h
  const v = await uploadVideo(file);
  const r = { ...v, at: Date.now() };
  uploads.set(key, r);
  return r;
}

/** Models that turned down a thinking budget (so we stop sending one). */
let noBudget = false;

async function gen<T>(task: string, parts: any[], schema: object, quick = false): Promise<T> {
  const config = { responseMimeType: 'application/json', responseJsonSchema: schema, temperature: 0.1 };
  const ask = (c: object) => generate({ contents: createUserContent(parts), config: c });
  let res: Awaited<ReturnType<typeof ask>>;
  if (quick && !noBudget) {
    // a one-line description doesn't need the model to think first (thinking is billed as output)
    try {
      res = await ask({ ...config, thinkingConfig: { thinkingBudget: 0 } });
    } catch (e) {
      if (!/thinking|budget/i.test(String((e as Error)?.message ?? e))) throw e;
      noBudget = true;
      res = await ask(config);
    }
  } else res = await ask(config);
  const um = res.usageMetadata;
  recordUsage({ provider: 'gemini', model: geminiModel(), task, input: (um?.promptTokenCount ?? 0) - (um?.cachedContentTokenCount ?? 0), cached: um?.cachedContentTokenCount ?? 0, output: (um?.candidatesTokenCount ?? 0) + (um?.thoughtsTokenCount ?? 0) });
  return JSON.parse(res.text ?? '{}') as T;
}

const frameJpg = async (file: string, t: number, width = 640) => {
  const dir = path.join(config.dataDir, 'cache', 'frames');
  fs.mkdirSync(dir, { recursive: true });
  const out = path.join(dir, `${crypto.createHash('sha1').update(`${file}:${t.toFixed(3)}:${width}`).digest('hex').slice(0, 16)}.jpg`);
  if (!fs.existsSync(out)) await extractFrame(file, Math.max(0, t), out, width);
  return fs.readFileSync(out).toString('base64');
};

const gemini: VisionProvider = {
  name: 'gemini',
  async findEvents(file, event, duration) {
    const v = await uploaded(file);
    // Denser sampling for short clips: timing gets better, cost scales with frames.
    const fps = duration <= 60 ? 5 : duration <= 300 ? 2 : 1;
    const video = { ...createPartFromUri(v.uri, v.mimeType), videoMetadata: { fps } };
    const r = await gen<{ events: { time_s: number; confidence: number; description: string; box_2d?: number[] }[] }>(
      'vision-events',
      [video, readResource('prompts/vision-events.md').replace('{{EVENT}}', event)],
      {
        type: 'object',
        properties: {
          events: {
            type: 'array',
            items: {
              type: 'object',
              properties: { time_s: { type: 'number' }, confidence: { type: 'number' }, description: { type: 'string' }, box_2d: { type: 'array', items: { type: 'number' } } },
              required: ['time_s', 'confidence', 'description'],
            },
          },
        },
        required: ['events'],
      },
    );
    return (r.events ?? [])
      .filter((e) => e.confidence >= 0.4 && e.time_s >= 0 && e.time_s <= duration + 0.5)
      .map((e) => ({ t: e.time_s, confidence: e.confidence, description: e.description, box: box2d(e.box_2d) }));
  },
  async refine(file, event, t) {
    const step = 0.25;
    const ts = [-3, -2, -1, 0, 1, 2, 3].map((k) => Math.max(0, t + k * step));
    const parts: any[] = [];
    for (const [i, tt] of ts.entries()) parts.push(`Frame ${i} (${tt.toFixed(2)} s)`, createPartFromBase64(await frameJpg(file, tt), 'image/jpeg'));
    parts.push(readResource('prompts/vision-refine.md').replace('{{EVENT}}', event).replace('{{STEP}}', String(step)));
    const r = await gen<{ frame: number }>('vision-refine', parts, { type: 'object', properties: { frame: { type: 'integer' } }, required: ['frame'] });
    return r.frame >= 0 && r.frame < ts.length ? ts[r.frame] : t;
  },
  async locate(frames, object) {
    const out: Region[][] = [];
    for (let i = 0; i < frames.length; i += 12) {
      const batch = frames.slice(i, i + 12);
      const parts: any[] = [];
      for (const [k, f] of batch.entries()) parts.push(`Image ${k}`, createPartFromBase64(await frameJpg(f.file, f.t), 'image/jpeg'));
      parts.push(readResource('prompts/vision-locate.md').replaceAll('{{OBJECT}}', object));
      const r = await gen<{ images: { index: number; boxes: { box_2d: number[] }[] }[] }>('vision-locate', parts, {
        type: 'object',
        properties: {
          images: {
            type: 'array',
            items: {
              type: 'object',
              properties: { index: { type: 'integer' }, boxes: { type: 'array', items: { type: 'object', properties: { box_2d: { type: 'array', items: { type: 'number' } } }, required: ['box_2d'] } } },
              required: ['index', 'boxes'],
            },
          },
        },
        required: ['images'],
      });
      for (let k = 0; k < batch.length; k++) {
        const img = (r.images ?? []).find((x) => x.index === k);
        out.push((img?.boxes ?? []).map((b) => box2d(b.box_2d)).filter((b): b is Region => !!b).slice(0, 6));
      }
    }
    return out;
  },
};

const described = new Map<string, string>();
(gemini as VisionProvider).describe = async (file, t) => {
  const key = `${file}:${t.toFixed(1)}`;
  if (described.has(key)) return described.get(key)!;
  const r = await gen<{ description: string }>(
    'vision-describe',
    [createPartFromBase64(await frameJpg(file, t, 768), 'image/jpeg'), readResource('prompts/vision-describe.md')],
    { type: 'object', properties: { description: { type: 'string' } }, required: ['description'] },
    true,
  );
  const d = (r.description ?? '').trim().slice(0, 600);
  described.set(key, d);
  return d;
};

// ── Scripted results (tests) ─────────────────────────────────────────────────
interface FakeSpec {
  events: Record<string, { t: number; confidence?: number; description?: string }[]>; // keyword → events
  objects: Record<string, Track>; // keyword → boxes over source time
  describe?: string;
}
function fake(file: string): VisionProvider {
  const spec: FakeSpec = JSON.parse(fs.readFileSync(file, 'utf8'));
  const match = <T>(rec: Record<string, T>, text: string) => Object.entries(rec).find(([k]) => text.toLowerCase().includes(k.toLowerCase()))?.[1];
  return {
    name: 'fake',
    findEvents: async (_f, event) => (match(spec.events, event) ?? []).map((e) => ({ t: e.t, confidence: e.confidence ?? 0.9, description: e.description ?? event, box: null })),
    refine: async (_f, _e, t) => t,
    locate: async (frames, object) => frames.map((f) => trackAt(match(spec.objects, object) ?? [], f.t)),
    describe: async () => spec.describe ?? '',
  };
}

export function visionProvider(): VisionProvider | null {
  if (process.env.ARK_FAKE_VISION) return fake(process.env.ARK_FAKE_VISION);
  return geminiAvailable() ? gemini : null;
}

/** Cached event search per file + event wording. */
export async function findEventsCached(p: VisionProvider, file: string, event: string, refine: boolean): Promise<VisualEvent[]> {
  const cache = `${file}.vision.json`;
  const all: Record<string, VisualEvent[]> = fs.existsSync(cache) ? JSON.parse(fs.readFileSync(cache, 'utf8')) : {};
  const key = `${p.name}:${refine ? 'r' : ''}:${event.trim().toLowerCase()}`;
  if (all[key]) return all[key];
  const dur = (await probe(file)).duration;
  let ev = await p.findEvents(file, event, dur);
  if (refine) {
    const refined: VisualEvent[] = [];
    for (const e of ev.slice(0, 20)) refined.push({ ...e, t: await p.refine(file, event, e.t).catch(() => e.t) });
    ev = [...refined, ...ev.slice(20)];
  }
  // de-duplicate hits closer than 0.3 s
  ev.sort((a, b) => a.t - b.t);
  ev = ev.filter((e, i) => i === 0 || e.t - ev[i - 1].t > 0.3);
  all[key] = ev;
  fs.writeFileSync(cache, JSON.stringify(all));
  return ev;
}

/**
 * Snap times to the nearest strong audio onset within ±window (e.g. Minecraft's pickup "pop",
 * a hit, a block break). Leaves a time alone when there's no clear onset nearby.
 */
export async function snapToSound(file: string, times: number[], window = 0.6): Promise<{ t: number; snapped: boolean }[]> {
  const { rate, peaks: p } = await peaks(file);
  const onset = p.map((v, i) => {
    let m = 0;
    for (let k = Math.max(0, i - 10); k < i; k++) m += p[k];
    return Math.max(0, v - m / Math.max(1, Math.min(10, i)));
  });
  const sorted = [...onset].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)] ?? 0;
  return times.map((t) => {
    const a = Math.max(1, Math.floor((t - window) * rate));
    const b = Math.min(onset.length - 1, Math.ceil((t + window) * rate));
    let best = -1;
    let bv = 0;
    for (let i = a; i <= b; i++) if (onset[i] > bv) ((bv = onset[i]), (best = i));
    const strong = bv > 0.12 && bv > median * 4;
    return strong ? { t: best / rate, snapped: true } : { t, snapped: false };
  });
}
