/**
 * Gemini: native video understanding. We upload the whole reel once and ask for structured
 * per-shot labels against the cut list we detected locally.
 */
import { GoogleGenAI, createPartFromUri, createUserContent, FileState } from '@google/genai';
import { config } from '../config';
import { recordUsage } from './usage';

let client: GoogleGenAI | null = null;
function ai() {
  if (!config.gemini.key) throw new Error('GEMINI_API_KEY is not set');
  return (client ??= new GoogleGenAI({ apiKey: config.gemini.key }));
}

export const geminiAvailable = () => !!config.gemini.key;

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
    const res = await ai().models.generateContent({
      model: config.gemini.model,
      contents: createUserContent(extra ? [...parts, extra] : parts),
      config: { responseMimeType: 'application/json', responseJsonSchema: opts.schema, temperature: 0.2 },
    });
    const um = res.usageMetadata;
    recordUsage({
      provider: 'gemini',
      model: config.gemini.model,
      task: opts.task,
      input: um?.promptTokenCount ?? 0,
      output: (um?.candidatesTokenCount ?? 0) + (um?.thoughtsTokenCount ?? 0),
    });
    return JSON.parse(res.text ?? '') as T;
  };
  try {
    return await attempt();
  } catch (e) {
    return await attempt(`Previous attempt failed (${(e as Error).message}). Return valid JSON only.`);
  }
}
