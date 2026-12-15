/**
 * Gemini: native video understanding. We upload the whole reel once and ask for structured
 * per-shot labels against the cut list we detected locally.
 */
import { GoogleGenAI, createPartFromUri, createUserContent, FileState } from '@google/genai';
import { config } from '../config';
import { recordUsage } from './usage';
import { getSecret } from '../secrets';

let client: GoogleGenAI | null = null;
let clientKey = '';
/** The Gemini key: .env first, then the one saved in the app (encrypted). */
export const geminiKey = () => getSecret('GEMINI_API_KEY') || config.gemini.key;
/** One client for the app. v1beta: model aliases like gemini-flash-latest, file uploads and JSON schemas all live there. */
export function ai() {
  const key = geminiKey();
  if (!key) throw new Error('No Gemini API key: add one in Connections → AI connections');
  if (!client || clientKey !== key) {
    client = new GoogleGenAI({ apiKey: key, apiVersion: 'v1beta' });
    clientKey = key;
  }
  return client;
}

let resolved: string | null = null;
const isNotFound = (e: unknown) => /not.?found|404|is not supported for generateContent/i.test(String((e as Error)?.message ?? e));

/** Rank a model name: newest plain Flash first (no lite/preview/tts/image/live variants). */
export function rankModel(name: string): number {
  const n = name.replace(/^models\//, '');
  if (!/flash/.test(n) || /tts|image|live|audio|embedding|thinking-exp|8b/.test(n)) return -1;
  const v = parseFloat(n.match(/gemini-(\d+(?:\.\d+)?)/)?.[1] ?? '0');
  let score = v * 100;
  if (/lite/.test(n)) score -= 30;
  if (/preview|exp/.test(n)) score -= 10;
  if (/-latest$/.test(n)) score += 5;
  return score;
}

/** Ask Google which models this key can use and pick the best Flash one. */
async function pickModel(): Promise<string> {
  const names: string[] = [];
  const pager = await ai().models.list({ config: { pageSize: 100 } });
  for await (const m of pager) {
    if (m.name && (!m.supportedActions || m.supportedActions.includes('generateContent'))) names.push(m.name.replace(/^models\//, ''));
  }
  const best = names.filter((n) => rankModel(n) >= 0).sort((a, b) => rankModel(b) - rankModel(a))[0];
  if (!best) throw new Error(`No Gemini Flash model is available for this key (found: ${names.slice(0, 8).join(', ') || 'none'})`);
  return best;
}

/** The model in use: GEMINI_MODEL if it works, otherwise the best one Google lists. */
export const geminiModel = () => resolved ?? config.gemini.model;

/** generateContent with automatic model fallback when the configured name doesn't exist (renamed/retired models). */
export async function generate(req: Omit<Parameters<ReturnType<typeof ai>['models']['generateContent']>[0], 'model'>) {
  try {
    return await ai().models.generateContent({ ...req, model: geminiModel() });
  } catch (e) {
    if (!isNotFound(e)) throw e;
    const was = geminiModel();
    resolved = await pickModel();
    if (resolved === was) throw e;
    console.warn(`[gemini] model "${was}" not available; using "${resolved}"`);
    return await ai().models.generateContent({ ...req, model: resolved });
  }
}

export const geminiAvailable = () => !!geminiKey();

export interface UploadedVideo {
  uri: string;
  mimeType: string;
}

export async function uploadVideo(filePath: string, mimeType = 'video/mp4'): Promise<UploadedVideo> {
  let f = await ai().files.upload({ file: filePath, config: { mimeType } });
  const started = Date.now();
  while (f.state === FileState.PROCESSING) {
    if (Date.now() - started > 180_000) throw new Error('Gemini file processing timed out');
    await new Promise((r) => setTimeout(r, 2000));
    f = await ai().files.get({ name: f.name! });
  }
  if (f.state === FileState.FAILED) throw new Error('Gemini could not process the video');
  return { uri: f.uri!, mimeType: f.mimeType ?? mimeType };
}

export async function geminiJson<T>(opts: {
  task: string;
  video?: UploadedVideo;
  prompt: string;
  schema: object;
}): Promise<T> {
  const parts: any[] = [];
  if (opts.video) parts.push(createPartFromUri(opts.video.uri, opts.video.mimeType));
  parts.push(opts.prompt);
  const attempt = async (extra = '') => {
    const res = await generate({
      contents: createUserContent(extra ? [...parts, extra] : parts),
      config: { responseMimeType: 'application/json', responseJsonSchema: opts.schema, temperature: 0.2 },
    });
    const um = res.usageMetadata;
    recordUsage({
      provider: 'gemini',
      model: geminiModel(),
      task: opts.task,
      input: (um?.promptTokenCount ?? 0) - (um?.cachedContentTokenCount ?? 0),
      cached: um?.cachedContentTokenCount ?? 0,
      output: (um?.candidatesTokenCount ?? 0) + (um?.thoughtsTokenCount ?? 0),
    });
    try {
      return JSON.parse(res.text ?? '') as T;
    } catch {
      throw new SyntaxError('The answer was not valid JSON');
    }
  };
  // the video goes first, so a retry (and the next question about the same video) reuses Google's cache
  try {
    return await attempt();
  } catch (e) {
    if (!(e instanceof SyntaxError)) throw e; // quota, network, safety: asking again won't help
    return await attempt(`Previous attempt failed (${(e as Error).message}). Return valid JSON only.`);
  }
}
