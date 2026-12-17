/**
 * Fish Audio (fish.audio): text to speech with any of its voices, including your own cloned voices.
 * API as used by Fish's official SDK (fish-audio-sdk): POST /v1/tts with the model in a `model` header,
 * voices are "models" (GET/POST/DELETE /model), credit at /wallet/self/api-credit.
 */
import fs from 'node:fs';
import path from 'node:path';
import { nanoid } from 'nanoid';
import { config } from '../config';
import { getSecret } from '../secrets';
import { recordUsage } from './usage';
import type { FishModel, FishVoice } from '../../shared/tts';

const BASE = 'https://api.fish.audio';
export const fishKey = () => getSecret('FISH_API_KEY') || process.env.FISH_API_KEY || '';
export const fishAvailable = () => !!fishKey();

async function call(p: string, init: RequestInit = {}): Promise<Response> {
  const key = fishKey();
  if (!key) throw new Error('No Fish Audio API key: add one in Connections → AI connections');
  const res = await fetch(`${BASE}${p}`, { ...init, headers: { authorization: `Bearer ${key}`, ...(init.headers as Record<string, string>) } });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    let msg = body;
    try {
      msg = JSON.parse(body).message ?? body;
    } catch {
      /* not JSON */
    }
    const why =
      res.status === 401 ? 'Fish Audio didn’t accept the API key.'
      : res.status === 402 ? `Not enough Fish Audio credit for this model. ${/free/i.test(msg) ? 'Pick the free model (S3 Pro Free) in the voice settings, or add API credit on fish.audio.' : ''}`
      : res.status === 404 ? 'That Fish Audio voice wasn’t found (it may be private to another account).'
      : `Fish Audio: ${String(msg).slice(0, 300) || res.statusText} (${res.status})`;
    const err = new Error(why) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  return res;
}

const toVoice = (m: any): FishVoice => ({
  id: m._id,
  title: m.title ?? 'Voice',
  description: m.description ?? '',
  state: m.state,
  languages: m.languages ?? [],
  tags: (m.tags ?? []).slice(0, 8),
  sample: m.samples?.[0]?.audio ?? null,
  mine: !!m.__mine,
  visibility: m.visibility,
});

/** Your own voices (clones included), or a search of the public library. */
export async function fishVoices(opts: { mine?: boolean; query?: string; language?: string; size?: number }): Promise<FishVoice[]> {
  const q = new URLSearchParams({ page_size: String(opts.size ?? 30), page_number: '1' });
  if (opts.mine) q.set('self', 'true');
  if (opts.query?.trim()) q.set('title', opts.query.trim());
  if (opts.language && !opts.mine) q.set('language', opts.language);
  q.set('sort_by', opts.query?.trim() && !opts.mine ? 'score' : 'task_count');
  const j: any = await (await call(`/model?${q}`)).json();
  return (j.items ?? []).filter((m: any) => m.type === 'tts').map((m: any) => toVoice({ ...m, __mine: opts.mine }));
}

/** A voice id from an id or a fish.audio link (…/m/<id>, …/app/m/<id>, ?voice=<id>). */
export function fishVoiceId(input: string): string | null {
  const s = input.trim();
  const m = s.match(/[0-9a-f]{32}/i);
  return m ? m[0].toLowerCase() : null;
}

export async function fishVoice(id: string): Promise<FishVoice> {
  return toVoice(await (await call(`/model/${id}`)).json());
}

export async function fishDelete(id: string) {
  await call(`/model/${id}`, { method: 'DELETE' });
}

/** Clone a voice from recordings: a private Fish voice trained in "fast" mode (ready in seconds). */
export async function fishClone(opts: { title: string; files: string[]; texts?: string[]; description?: string }): Promise<FishVoice> {
  const form = new FormData();
  form.set('type', 'tts');
  form.set('title', opts.title.slice(0, 80));
  form.set('description', opts.description ?? 'Cloned in ARK VIDEO');
  form.set('visibility', 'private');
  form.set('train_mode', 'fast');
  form.set('enhance_audio_quality', 'true');
  for (const t of opts.texts ?? []) if (t.trim()) form.append('texts', t.trim());
  for (const f of opts.files) form.append('voices', new Blob([fs.readFileSync(f)]), path.basename(f));
  return toVoice({ ...(await (await call('/model', { method: 'POST', body: form })).json()), __mine: true });
}

/** Account credit (also a cheap check that the key works). */
export async function fishCredit(): Promise<{ credit: number; hasCredit: boolean }> {
  const j: any = await (await call('/wallet/self/api-credit')).json();
  return { credit: Number(j.available_credit ?? j.credit ?? 0), hasCredit: !!j.has_credit };
}

/** Speed per ARK style: Fish has no style prompt here, so styles only set the pace (nothing extra is spoken). */
const STYLE_SPEED: Record<string, number> = { hype: 1.08, trailer: 0.93, friendly: 1, calm: 0.94 };

/**
 * Speak `text` with a Fish voice → an mp3 in the media folder. `model` "auto" uses S3 Pro and, when the
 * account has no credit for it, the free S3 Pro tier.
 */
export async function fishSpeak(text: string, voiceId: string, style: string | undefined, model: FishModel = 'auto'): Promise<{ file: string; model: string; note?: string }> {
  const body = JSON.stringify({
    text,
    reference_id: voiceId,
    format: 'mp3',
    mp3_bitrate: 192,
    latency: 'normal', // best quality: voice-overs aren't live
    normalize: true,
    prosody: { speed: STYLE_SPEED[style ?? ''] ?? 1, volume: 0 },
  });
  const ask = (m: string) => call('/v1/tts', { method: 'POST', headers: { model: m, 'content-type': 'application/json' }, body });
  let used = model === 'auto' ? 's3-pro' : model;
  let note: string | undefined;
  let res: Response;
  try {
    res = await ask(used);
  } catch (e) {
    if (model !== 'auto' || (e as { status?: number }).status !== 402) throw e;
    used = 's3-pro-free';
    note = 'No Fish Audio credit for S3 Pro, so the free tier (S3 Pro Free) was used.';
    res = await ask(used);
  }
  const audio = Buffer.from(await res.arrayBuffer());
  if (audio.length < 200) throw new Error('Fish Audio returned no audio.');
  const dir = path.join(config.mediaDir, 'assets');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${nanoid(10)}.mp3`);
  fs.writeFileSync(file, audio);
  recordUsage({ provider: 'fish', model: used, task: 'tts', input: text.length, output: 0 });
  return { file, model: used, note };
}
